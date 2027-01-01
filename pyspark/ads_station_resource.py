# -*- coding: utf-8 -*-
"""
ADS 站点资源分布分析：Hive DWS -> MySQL ADS
上游（Hive）：chargerdb.dws_station_facility_stats
下游（MySQL）：charger_ads.ads_station_resource
运行方式（虚拟机 Spark）：
    /home/hadoop/spark-3.3.0/bin/spark-submit \
      --master 'local[*]' \
      --driver-memory 1g \
      --jars /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar \
      ads_station_resource.py
前置：
    1. Hive DWS 层 dws_station_facility_stats 已生成；
    2. MySQL 已执行 ADS 建表脚本（charger_ads 库及 ads_station_resource 表已存在）；
    3. Spark 已复制 hive-site.xml，enableHiveSupport 可读到 chargerdb。
"""

import os

from pyspark.sql import SparkSession

# ===================== MySQL 连接信息（与同目录脚本保持一致） =====================
MYSQL_HOST = os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("CHARGER_MYSQL_PORT", "3306"))
MYSQL_DB = os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads")
MYSQL_USER = os.getenv("CHARGER_MYSQL_USER", "charger_user")
MYSQL_PASSWORD = os.getenv("CHARGER_MYSQL_PASSWORD", "")
# 与同目录其他脚本保持一致，使用 8.x 驱动
MYSQL_JAR = os.getenv(
    "MYSQL_JAR",
    "/home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar",
)
MYSQL_DRIVER = "com.mysql.cj.jdbc.Driver"

jdbc_url = (
    "jdbc:mysql://{0}:{1}/{2}?useSSL=false"
    "&useUnicode=true&characterEncoding=utf8"
    "&allowPublicKeyRetrieval=true"
    "&serverTimezone=Asia/Shanghai"
).format(MYSQL_HOST, MYSQL_PORT, MYSQL_DB)

jdbc_props = {
    "user": MYSQL_USER,
    "password": MYSQL_PASSWORD,
    "driver": MYSQL_DRIVER,
}

# ===================== 构建 SparkSession =====================
spark = (
    SparkSession.builder
    .appName("ADS_Station_Resource")
    .config("spark.jars", MYSQL_JAR)
    .config("hive.metastore.uris", "thrift://master:9083")
    .enableHiveSupport()
    .getOrCreate()
)
spark.sparkContext.setLogLevel("WARN")

# ===================== 1. 读取 Hive DWS 站点设施分布 =====================
resource = spark.sql(
    """
    SELECT district,
           facility_type,
           station_cnt,
           device_total,
           max_device,
           location_cnt
    FROM chargerdb.dws_station_facility_stats
    WHERE district IS NOT NULL
    """
)

# ===================== 2. 写入 ADS 表（区域 × 设施类型粒度） =====================
(resource
    .coalesce(1)
    .write
    .mode("overwrite")
    .option("truncate", "true")
    .option("batchsize", "1000")
    .jdbc(url=jdbc_url, table="ads_station_resource", properties=jdbc_props))

# ===================== 3. 控制台核对结果 =====================
print("===== ads_station_resource 行数 =====")
print(resource.count())
resource.show(50, truncate=False)

spark.stop()
