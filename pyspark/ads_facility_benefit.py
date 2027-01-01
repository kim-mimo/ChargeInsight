# -*- coding: utf-8 -*-
"""
===============================================================================
设施类型效益分析（方向 3）—— PySpark 计算脚本
数据流：Hive chargerdb.dws_order_facility_benefit
        → PySpark 计算占比 / 单均指标 / 排名
        → MySQL charger_ads.ads_facility_benefit
===============================================================================
运行前准备（三件事，缺一不可）
1) Hive 元数据服务活着：在 master 上确认 ss -lntp | grep 9083 有监听
2) Spark 能读 Hive：确认 /home/hadoop/spark-3.3.0/conf 下有 hive-site.xml
3) MySQL 驱动存在：ls -lh /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar

运行命令（在 master 或 slave1 任一台执行）：
  mkdir -p /home/hadoop/spark_scripts
  # 把本文件上传成 /home/hadoop/spark_scripts/ads_facility_benefit.py
  /home/hadoop/spark-3.3.0/bin/spark-submit --master local[*] --driver-memory 1g \
      --jars /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar \
      /home/hadoop/spark_scripts/ads_facility_benefit.py
===============================================================================
"""

import os

from pyspark.sql import SparkSession
from pyspark.sql import functions as F
from pyspark.sql.window import Window

# ============ MySQL 连接（由环境变量提供，不要写入真实凭据） ============
MYSQL_HOST = os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("CHARGER_MYSQL_PORT", "3306"))
MYSQL_DB   = os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads")
MYSQL_USER = os.getenv("CHARGER_MYSQL_USER", "charger_user")
MYSQL_PWD  = os.getenv("CHARGER_MYSQL_PASSWORD", "")
JDBC_JAR   = os.getenv(
    "MYSQL_JAR",
    "/home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar",
)

MYSQL_URL = (
    "jdbc:mysql://%s:%s/%s?useSSL=false&allowPublicKeyRetrieval=true"
    "&serverTimezone=Asia/Shanghai"
    "&characterEncoding=utf8&rewriteBatchedStatements=true"
    % (MYSQL_HOST, MYSQL_PORT, MYSQL_DB)
)

# ============ 1. 建 SparkSession ============
spark = (
    SparkSession.builder
    .appName("ads_facility_benefit")
    .config("spark.jars", JDBC_JAR)
    .config("spark.sql.warehouse.dir", "/hive/warehouse")
    .config("spark.sql.catalogImplementation", "hive")
    .enableHiveSupport()
    .getOrCreate()
)
spark.sparkContext.setLogLevel("WARN")

try:
    # ============ 2. 读 DWS 表 ============
    dws = spark.sql("""
        SELECT
            facility_type,
            order_cnt,
            total_kwh,
            total_fee,
            avg_unit_price,
            avg_hours
        FROM chargerdb.dws_order_facility_benefit
        WHERE facility_type IS NOT NULL
    """)

    row_cnt = dws.count()
    print("=" * 60)
    print("DWS 读取到 %d 条设施类型记录" % row_cnt)
    if row_cnt == 0:
        raise RuntimeError(
            "dws_order_facility_benefit 没有数据，先回去跑 DWS 聚合，再执行本脚本"
        )
    dws.show(truncate=False)

    # ============ 3. 总计行，用于算占比 ============
    total = dws.agg(
        F.sum("order_cnt").alias("t_order"),
        F.sum("total_kwh").alias("t_kwh"),
        F.sum("total_fee").alias("t_fee"),
    )

    # ============ 4. 派生指标 ============
    df = (
        dws.crossJoin(total)
        .withColumn(
            "facility_name",
            F.when(F.col("facility_type") == 1, "交流电")
             .when(F.col("facility_type") == 2, "直流电")
             .when(F.col("facility_type") == 3, "交直流一体")
             .when(F.col("facility_type") == 4, "其他类")
             .otherwise("未知"),
        )
        .withColumn(
            "avg_kwh",
            F.when(F.col("order_cnt") > 0,
                   F.round(F.col("total_kwh") / F.col("order_cnt"), 2))
             .otherwise(F.lit(0.0)),
        )
        .withColumn(
            "avg_fee",
            F.when(F.col("order_cnt") > 0,
                   F.round(F.col("total_fee") / F.col("order_cnt"), 2))
             .otherwise(F.lit(0.0)),
        )
        .withColumn(
            "kwh_share",
            F.when(F.col("t_kwh") > 0,
                   F.round(F.col("total_kwh") / F.col("t_kwh") * 100, 2))
             .otherwise(F.lit(0.0)),
        )
        .withColumn(
            "fee_share",
            F.when(F.col("t_fee") > 0,
                   F.round(F.col("total_fee") / F.col("t_fee") * 100, 2))
             .otherwise(F.lit(0.0)),
        )
        .withColumn(
            "order_share",
            F.when(F.col("t_order") > 0,
                   F.round(F.col("order_cnt") / F.col("t_order") * 100, 2))
             .otherwise(F.lit(0.0)),
        )
        # 连续并列排名（DENSE_RANK）：指标值相同则名次相同，后续名次不跳号。
        .withColumn(
            "kwh_rank",
            F.dense_rank().over(Window.orderBy(F.col("total_kwh").desc())),
        )
        .withColumn(
            "fee_rank",
            F.dense_rank().over(Window.orderBy(F.col("total_fee").desc())),
        )
        .withColumn("etl_time", F.current_timestamp())
    )

    # ============ 5. 整理成与 MySQL 表一致的列顺序和类型 ============
    ads = df.select(
        F.col("facility_type").cast("int").alias("facility_type"),
        F.col("facility_name"),
        F.col("order_cnt").cast("bigint").alias("order_cnt"),
        F.round(F.col("total_kwh"), 2).cast("decimal(18,2)").alias("total_kwh"),
        F.round(F.col("total_fee"), 2).cast("decimal(18,2)").alias("total_fee"),
        F.round(F.col("avg_unit_price"), 4).cast("decimal(10,4)").alias("avg_unit_price"),
        F.round(F.col("avg_hours"), 2).cast("decimal(10,2)").alias("avg_hours"),
        F.col("avg_kwh").cast("decimal(10,2)").alias("avg_kwh"),
        F.col("avg_fee").cast("decimal(10,2)").alias("avg_fee"),
        F.col("kwh_share").cast("decimal(6,2)").alias("kwh_share"),
        F.col("fee_share").cast("decimal(6,2)").alias("fee_share"),
        F.col("order_share").cast("decimal(6,2)").alias("order_share"),
        F.col("kwh_rank").cast("int").alias("kwh_rank"),
        F.col("fee_rank").cast("int").alias("fee_rank"),
        F.col("etl_time"),
    ).orderBy("facility_type")

    print("-" * 60)
    print("待写入 MySQL 的 ADS 结果：")
    ads.show(truncate=False)

    chk = ads.agg(
        F.sum("order_share").alias("s_order"),
        F.sum("kwh_share").alias("s_kwh"),
        F.sum("fee_share").alias("s_fee"),
    ).collect()[0]
    print("占比合计校验（应接近 100）：order=%.2f  kwh=%.2f  fee=%.2f"
          % (chk["s_order"] or 0, chk["s_kwh"] or 0, chk["s_fee"] or 0))

    # ============ 6. 写入 MySQL ============
    (
        ads.write
        .format("jdbc")
        .option("url", MYSQL_URL)
        .option("dbtable", "ads_facility_benefit")
        .option("user", MYSQL_USER)
        .option("password", MYSQL_PWD)
        .option("driver", "com.mysql.cj.jdbc.Driver")
        .option("truncate", "true")
        .option("batchsize", 1000)
        .mode("overwrite")
        .save()
    )
    print("=" * 60)
    print("写入完成：%s.ads_facility_benefit" % MYSQL_DB)
    print("如需核对，在 DataGrip 里执行：SELECT * FROM charger_ads.ads_facility_benefit;")

finally:
    spark.stop()
