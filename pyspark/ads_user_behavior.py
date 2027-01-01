# -*- coding: utf-8 -*-
"""
ADS 用户平台汇总（用户 × 平台粒度）：Hive DWS -> MySQL
上游（Hive）：chargerdb.dws_order_user_behavior
下游（MySQL）：charger_ads.ads_user_behavior（唯一写入的 ADS 表）

数据流：
    Hive chargerdb.dws_order_user_behavior
      -> 清洗/规范化（user_id、platform、指标字段沿用 DWS 口径）
      -> MySQL charger_ads.ads_user_behavior

运行方式（虚拟机 Spark，把本文件上传为 /home/hadoop/spark_scripts/ads_user_behavior.py）：
    /home/hadoop/spark-3.3.0/bin/spark-submit \
      --master 'local[*]' \
      --driver-memory 1g \
      --jars /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar \
      /home/hadoop/spark_scripts/ads_user_behavior.py

前置条件：
    1. Hive DWS 表 chargerdb.dws_order_user_behavior 已生成且有数据；
    2. Spark conf 下已有 hive-site.xml，Hive Metastore 9083 已启动；
    3. MySQL 驱动 jar 已放到 /home/hadoop/spark-3.3.0/jars/；
    4. MySQL 中已创建 charger_ads.ads_user_behavior 表（建表 SQL 见下）。

配置通过环境变量提供（不要提交真实凭据）：
    MySQL 连接：CHARGER_MYSQL_HOST / CHARGER_MYSQL_PORT / CHARGER_MYSQL_DATABASE /
                CHARGER_MYSQL_USER / CHARGER_MYSQL_PASSWORD
    JDBC jar：MYSQL_JAR（默认 /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar）
    Metastore：HIVE_METASTORE_URIS（默认 thrift://master:9083）

MySQL 建表 SQL（在 DataGrip 中执行）：
    USE charger_ads;
    CREATE TABLE IF NOT EXISTS ads_user_behavior (
      user_id      BIGINT        COMMENT '用户ID',
      platform     VARCHAR(20)   COMMENT '使用平台 android/ios/web',
      order_cnt    BIGINT        COMMENT '订单总数（充电频次）',
      total_kwh    DECIMAL(18,2) COMMENT '总充电量(kWh)',
      total_fee    DECIMAL(18,2) COMMENT '总充电费用(元)',
      avg_fee      DECIMAL(18,2) COMMENT '平均单次费用(元)',
      avg_kwh      DECIMAL(18,2) COMMENT '平均单次电量(kWh)',
      active_days  BIGINT        COMMENT '活跃天数（同一用户有订单的不同日期数）',
      PRIMARY KEY (user_id, platform)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4
      COMMENT = '用户行为分析ADS表（用户×平台粒度）';
"""

import os

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

# ===================== MySQL / Hive 配置（按虚拟机环境，可用环境变量覆盖） =====================
MYSQL_HOST = os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("CHARGER_MYSQL_PORT", "3306"))
MYSQL_DB = os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads")
MYSQL_USER = os.getenv("CHARGER_MYSQL_USER", "charger_user")
MYSQL_PASSWORD = os.getenv("CHARGER_MYSQL_PASSWORD", "")

MYSQL_JAR = os.getenv(
    "MYSQL_JAR",
    "/home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar",
)
MYSQL_DRIVER = "com.mysql.cj.jdbc.Driver"

MYSQL_TABLE = "ads_user_behavior"

HIVE_DWS_TABLE = "chargerdb.dws_order_user_behavior"
HIVE_METASTORE_URIS = os.getenv("HIVE_METASTORE_URIS", "thrift://master:9083")

MYSQL_URL = (
    "jdbc:mysql://{host}:{port}/{db}"
    "?useUnicode=true&characterEncoding=utf8&useSSL=false"
    "&allowPublicKeyRetrieval=true"
    "&serverTimezone=Asia/Shanghai"
    "&rewriteBatchedStatements=true"
).format(host=MYSQL_HOST, port=MYSQL_PORT, db=MYSQL_DB)


def write_mysql(df, dbtable):
    """覆盖写入 MySQL；truncate=true 保留表结构，清空后重灌。"""
    (
        df.write
        .format("jdbc")
        .option("url", MYSQL_URL)
        .option("dbtable", dbtable)
        .option("user", MYSQL_USER)
        .option("password", MYSQL_PASSWORD)
        .option("driver", MYSQL_DRIVER)
        .option("truncate", "true")
        .option("batchsize", "1000")
        .mode("overwrite")
        .save()
    )


def read_mysql(spark, dbtable):
    """回读 MySQL 表，用于写入结果验证。"""
    return (
        spark.read
        .format("jdbc")
        .option("url", MYSQL_URL)
        .option("dbtable", dbtable)
        .option("user", MYSQL_USER)
        .option("password", MYSQL_PASSWORD)
        .option("driver", MYSQL_DRIVER)
        .load()
    )


def main():
    spark = (
        SparkSession.builder
        .appName("ads_user_behavior")
        .config("spark.jars", MYSQL_JAR)
        .config("hive.metastore.uris", HIVE_METASTORE_URIS)
        .enableHiveSupport()
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("WARN")

    try:
        # ===================== 1. 读取 Hive DWS 用户行为表 =====================
        dws = spark.sql(
            """
            SELECT
                user_id,
                platform,
                order_cnt,
                total_kwh,
                total_fee,
                avg_fee,
                avg_kwh,
                active_days
            FROM chargerdb.dws_order_user_behavior
            WHERE platform IS NOT NULL
              AND TRIM(platform) <> ''
              AND user_id IS NOT NULL
            """
        )

        dws_rows = dws.count()
        print("=" * 60)
        print("DWS 读取到 %d 条用户×平台记录" % dws_rows)
        if dws_rows == 0:
            raise RuntimeError(
                "dws_order_user_behavior 没有数据，请先完成用户行为 DWS 聚合，再执行本脚本"
            )
        dws.show(10, truncate=False)

        # DWS 设计粒度是 (user_id, platform)，若出现重复会导致 MySQL 主键冲突
        distinct_keys = dws.select("user_id", "platform").distinct().count()
        if distinct_keys != dws_rows:
            raise RuntimeError(
                "dws_order_user_behavior 存在重复的 (user_id, platform) 记录："
                "总行数=%d，去重后=%d，请先检查 DWS 聚合" % (dws_rows, distinct_keys)
            )

        # ===================== 2. 整理成与 MySQL 表一致的列和类型 =====================
        ads = (
            dws.select(
                F.col("user_id").cast("bigint").alias("user_id"),
                F.lower(F.trim(F.col("platform"))).cast("string").alias("platform"),
                F.col("order_cnt").cast("bigint").alias("order_cnt"),
                F.round(F.col("total_kwh"), 2).cast("decimal(18,2)").alias("total_kwh"),
                F.round(F.col("total_fee"), 2).cast("decimal(18,2)").alias("total_fee"),
                F.round(F.col("avg_fee"), 2).cast("decimal(18,2)").alias("avg_fee"),
                F.round(F.col("avg_kwh"), 2).cast("decimal(18,2)").alias("avg_kwh"),
                F.col("active_days").cast("bigint").alias("active_days"),
            )
            .orderBy(F.col("platform").asc(), F.col("user_id").asc())
            .coalesce(1)
        )

        # ===================== 3. 写入前预览与简单对账 =====================
        print("=" * 60)
        print("待写入 ads_user_behavior（前 10 行）：")
        ads.show(10, truncate=False)
        print("待写入行数：%d" % ads.count())
        print("各平台行数分布：")
        ads.groupBy("platform").count().orderBy("platform").show(20, truncate=False)

        # ===================== 4. 写入 MySQL（唯一 ADS 表） =====================
        write_mysql(ads, MYSQL_TABLE)
        print("写入完成：MySQL %s.%s" % (MYSQL_DB, MYSQL_TABLE))

        # ===================== 5. 回读验证 =====================
        check = read_mysql(spark, MYSQL_TABLE)
        print("MySQL %s 回读行数: %d" % (MYSQL_TABLE, check.count()))
        check.orderBy(F.col("platform").asc(), F.col("user_id").asc()).show(10, truncate=False)

    finally:
        spark.stop()


if __name__ == "__main__":
    main()
