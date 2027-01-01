# -*- coding: utf-8 -*-
"""
ADS 时间规律分析（按日粒度）：Hive DWS -> MySQL
上游（Hive）：chargerdb.dws_order_time_pattern
下游（MySQL）：charger_ads.ads_time_pattern

数据流：
    Hive chargerdb.dws_order_time_pattern（日期 × 星期类型 × 开始小时）
      -> 保留 stat_date，生成 hour_slot、time_period 和单均指标
      -> MySQL charger_ads.ads_time_pattern

口径说明：
    1. 与 DWS 保持 stat_date × week_flag × start_hour 粒度，按日写入；
    2. 不在写入阶段合并成 48 行或补零，工作日/周末 × 24 小时画像在查询时聚合；
    3. order_ratio、peak_tag 依赖跨日比较，不写入按日明细；
    4. order_cnt、total_kwh、total_fee、avg_hours 直接沿用 DWS 口径。

运行方式：
    /home/hadoop/spark-3.3.0/bin/spark-submit \
      --master 'local[*]' \
      --jars /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar \
      /home/hadoop/spark_scripts/ads_time_pattern.py
"""

import os

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

# ---------- 按虚拟机实际环境配置（连接参数由环境变量提供） ----------
MYSQL_JAR = os.getenv(
    "MYSQL_JAR",
    "/home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar",
)

MYSQL_HOST = os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("CHARGER_MYSQL_PORT", "3306"))
MYSQL_DB = os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads")

MYSQL_URL = (
    "jdbc:mysql://%s:%s/%s"
    "?useUnicode=true&characterEncoding=utf8&useSSL=false"
    "&allowPublicKeyRetrieval=true"
    "&serverTimezone=Asia/Shanghai&rewriteBatchedStatements=true"
    % (MYSQL_HOST, MYSQL_PORT, MYSQL_DB)
)
MYSQL_USER = os.getenv("CHARGER_MYSQL_USER", "charger_user")
MYSQL_PASSWORD = os.getenv("CHARGER_MYSQL_PASSWORD", "")
MYSQL_DRIVER = "com.mysql.cj.jdbc.Driver"

MYSQL_TABLE = "ads_time_pattern"


def write_mysql(df, dbtable):
    """覆盖写入 MySQL；truncate=true 保留建表结构、清空后重灌。"""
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
    """从 MySQL 回读表，用于写入结果验证。"""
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
        .appName("ads_time_pattern_按日粒度版")
        .config("spark.jars", MYSQL_JAR)
        .config("hive.metastore.uris", "thrift://master:9083")
        .enableHiveSupport()
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("WARN")

    try:
        # 1. 读取 DWS 的按日时间规律明细
        dws = spark.sql(
            """
            SELECT
                stat_date,
                week_flag,
                start_hour,
                order_cnt,
                total_kwh,
                total_fee,
                avg_hours
            FROM chargerdb.dws_order_time_pattern
            """
        ).cache()

        dws_rows = dws.count()
        print("=" * 60)
        print("DWS 读取到 %d 条按日时间记录" % dws_rows)
        if dws_rows == 0:
            raise RuntimeError(
                "dws_order_time_pattern 没有数据，请先完成 DWS 聚合，再执行本脚本"
            )

        distinct_keys = (
            dws.select("stat_date", "week_flag", "start_hour").distinct().count()
        )
        if distinct_keys != dws_rows:
            raise RuntimeError(
                "dws_order_time_pattern 存在重复的 (stat_date, week_flag, start_hour) "
                "记录：总行数=%d，去重后=%d，请先检查 DWS 聚合"
                % (dws_rows, distinct_keys)
            )

        # 2. 按日保留明细，生成与 ADS 表一致的派生字段
        ads = (
            dws.select(
                F.to_date(F.col("stat_date"), "yyyy-MM-dd").alias("stat_date"),
                F.col("week_flag").cast("string").alias("week_flag"),
                F.col("start_hour").cast("int").alias("start_hour"),
                F.col("order_cnt").cast("bigint").alias("order_cnt"),
                F.round(F.col("total_kwh"), 2).alias("total_kwh"),
                F.round(F.col("total_fee"), 2).alias("total_fee"),
                F.col("avg_hours").cast("double").alias("avg_hours"),
            )
            .withColumn(
                "hour_slot",
                F.concat(
                    F.lpad(F.col("start_hour").cast("string"), 2, "0"),
                    F.lit(":00-"),
                    F.lpad((F.col("start_hour") + 1).cast("string"), 2, "0"),
                    F.lit(":00"),
                ),
            )
            .withColumn(
                "time_period",
                F.when(F.col("start_hour") <= 6, F.lit("凌晨低谷"))
                .when(F.col("start_hour") <= 9, F.lit("早高峰"))
                .when(F.col("start_hour") <= 16, F.lit("日间平峰"))
                .when(F.col("start_hour") <= 19, F.lit("晚高峰"))
                .otherwise(F.lit("夜间")),
            )
            .withColumn(
                "kwh_per_order",
                F.when(
                    F.col("order_cnt") > 0,
                    F.round(F.col("total_kwh") / F.col("order_cnt"), 2),
                ).otherwise(F.lit(None).cast("double")),
            )
            .withColumn(
                "fee_per_order",
                F.when(
                    F.col("order_cnt") > 0,
                    F.round(F.col("total_fee") / F.col("order_cnt"), 2),
                ).otherwise(F.lit(None).cast("double")),
            )
            .select(
                F.col("stat_date").cast("date").alias("stat_date"),
                F.col("week_flag"),
                F.col("start_hour"),
                F.col("hour_slot"),
                F.col("time_period"),
                F.col("order_cnt"),
                F.col("total_kwh").cast("decimal(18,2)").alias("total_kwh"),
                F.col("total_fee").cast("decimal(18,2)").alias("total_fee"),
                F.when(
                    F.col("order_cnt") > 0,
                    F.round(F.col("avg_hours"), 2),
                )
                .otherwise(F.lit(None).cast("double"))
                .cast("decimal(10,2)")
                .alias("avg_hours"),
                F.col("kwh_per_order").cast("decimal(10,2)").alias("kwh_per_order"),
                F.col("fee_per_order").cast("decimal(10,2)").alias("fee_per_order"),
            )
            .orderBy(
                F.col("stat_date").asc(),
                F.col("start_hour").asc(),
            )
            .coalesce(1)
        ).cache()

        # 3. 写入前检查
        ads_rows = ads.count()
        invalid_dates = ads.filter(F.col("stat_date").isNull()).count()
        if invalid_dates > 0:
            raise RuntimeError(
                "发现 %d 条无法解析的 stat_date，请先检查 DWS 日期格式"
                % invalid_dates
            )

        dws_order_total = dws.agg(F.sum("order_cnt")).first()[0] or 0
        ads_order_total = ads.agg(F.sum("order_cnt")).first()[0] or 0
        print("=" * 60)
        print("DWS 行数：%d；待写入行数：%d" % (dws_rows, ads_rows))
        print("DWS 订单总数：%s；待写入订单总数：%s" % (
            dws_order_total, ads_order_total
        ))
        if ads_rows != dws_rows or int(ads_order_total) != int(dws_order_total):
            raise RuntimeError(
                "按日 ADS 与 DWS 的对账不一致：DWS 行数=%d、订单数=%s；"
                "ADS 行数=%d、订单数=%s"
                % (dws_rows, dws_order_total, ads_rows, ads_order_total)
            )

        print("待写入 ads_time_pattern（前 10 行）：")
        ads.show(10, truncate=False)

        # 4. 写入 MySQL
        write_mysql(ads, MYSQL_TABLE)
        print("写入完成：MySQL %s.%s" % (MYSQL_DB, MYSQL_TABLE))

        # 5. 回读验证
        check = read_mysql(spark, MYSQL_TABLE)
        print("MySQL %s 回读行数: %d" % (MYSQL_TABLE, check.count()))
        check.orderBy("stat_date", "start_hour").show(10, truncate=False)

    finally:
        spark.stop()


if __name__ == "__main__":
    main()
