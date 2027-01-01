import os

from pyspark.sql import SparkSession, functions as F, Window
from pyspark.sql.types import DecimalType

# MySQL 连接信息（由环境变量提供，不要写入真实凭据）
MYSQL_USER = os.getenv("CHARGER_MYSQL_USER", "charger_user")
MYSQL_PASSWORD = os.getenv("CHARGER_MYSQL_PASSWORD", "")
MYSQL_HOST = os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("CHARGER_MYSQL_PORT", "3306"))
MYSQL_DATABASE = os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads")

MYSQL_JAR = os.getenv(
    "MYSQL_JAR",
    "/home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar",
)

spark = SparkSession.builder \
    .appName("charger_to_mysql") \
    .config("spark.jars", MYSQL_JAR) \
    .config("spark.sql.catalogImplementation", "hive") \
    .config("hive.metastore.uris", os.getenv("HIVE_METASTORE_URIS", "thrift://master:9083")) \
    .enableHiveSupport() \
    .getOrCreate()

spark.sparkContext.setLogLevel("WARN")

# ADS 只读取 DWS，不访问 DWD、ODS
dws = spark.table("chargerdb.dws_order_station_day")

attrs = [
    "station_id", "station_name", "district", "address",
    "location_id", "facility_type", "device_count"
]

station = (
    dws.groupBy(*attrs)
    .agg(
        F.sum("order_cnt").cast("bigint").alias("order_cnt"),
        F.round(F.sum("total_kwh"), 2).cast(DecimalType(18, 2)).alias("total_kwh"),
        F.round(F.sum("total_fee"), 2).cast(DecimalType(18, 2)).alias("total_fee"),
        F.sum("weekday_order_cnt").cast("bigint").alias("weekday_order_cnt"),
        F.sum("weekend_order_cnt").cast("bigint").alias("weekend_order_cnt"),
        F.sum("fee_order_cnt").cast("bigint").alias("fee_order_cnt"),
    )
    .withColumn(
        "avg_kwh",
        F.round(F.col("total_kwh") / F.col("order_cnt"), 2).cast(DecimalType(18, 2)),
    )
)

# 排名：按指标降序，指标相同按 station_id 升序保证结果稳定
station = (
    station
    .withColumn(
        "kwh_rank",
        F.row_number().over(
            Window.orderBy(F.col("total_kwh").desc(), F.col("station_id").asc())
        ),
    )
    .withColumn(
        "fee_rank",
        F.row_number().over(
            Window.orderBy(F.col("total_fee").desc(), F.col("station_id").asc())
        ),
    )
    .withColumn(
        "order_rank",
        F.row_number().over(
            Window.orderBy(F.col("order_cnt").desc(), F.col("station_id").asc())
        ),
    )
)

result = station.select(
    "station_id", "station_name", "district", "address",
    "location_id", "facility_type", "device_count",
    "order_cnt", "total_kwh", "total_fee", "avg_kwh",
    "weekday_order_cnt", "weekend_order_cnt", "fee_order_cnt",
    "kwh_rank", "fee_rank", "order_rank",
)

print("准备写入 ADS 的站点数：", result.count())
result.orderBy("kwh_rank").show(10, truncate=False)

jdbc_url = (
    f"jdbc:mysql://{MYSQL_HOST}:{MYSQL_PORT}/{MYSQL_DATABASE}"
    "?useUnicode=true&characterEncoding=UTF-8"
    "&useSSL=false&allowPublicKeyRetrieval=true"
    "&serverTimezone=Asia/Shanghai"
)

result = result.coalesce(2)

(
    result.write
    .format("jdbc")
    .option("url", jdbc_url)
    .option("dbtable", "ads_station_operation")
    .option("user", MYSQL_USER)
    .option("password", MYSQL_PASSWORD)
    .option("driver", "com.mysql.cj.jdbc.Driver")
    .option("truncate", "true")
    .mode("append")
    .save()
)

spark.stop()
print("ads_station_operation 写入完成")
