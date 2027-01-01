# -*- coding: utf-8 -*-
"""
ADS 电池实时监测分析：Hive DWS -> MySQL
上游（Hive）：
    chargerdb.dws_charge_session_stats     会话级电池工况
    chargerdb.dws_realtime_device_hour     会话×日期×小时电池工况
下游（MySQL）：
    charger_ads.ads_battery_monitor        唯一写入的 ADS 表
    （会话 × 日期 × 小时粒度，保留两张 DWS 表的实际字段，并生成会话异常/小时异常标记）

范围：只做“哪个会话异常、哪个小时异常”，不重建 DWS。
异常口径：
    会话级：压差 max_voltage_diff、温差 max_temp_diff 或最高温度 temp_max
            超过阈值即异常。
    小时级：仅按该小时压差、温差判定；小时 DWS 没有绝对最高温度字段，
            因此不把会话级过温复制到全部小时。
    默认阈值 0.049V / 3.8℃ 取自当前样本分布的 P99；会话最高温度阈值
    39.3℃ 按当前样本会话最高温度分布约 P99 设定（不是设备安全标准）。
    可用环境变量 CHARGER_BATTERY_VDIFF_THRESHOLD、
    CHARGER_BATTERY_TDIFF_THRESHOLD、CHARGER_BATTERY_TEMP_MAX_THRESHOLD 覆盖。

运行方式（虚拟机 Spark，把本文件上传为 /home/hadoop/spark_scripts/ads_battery_monitor.py）：
    /home/hadoop/spark-3.3.0/bin/spark-submit \
      --master 'local[*]' \
      --driver-memory 1g \
      --jars /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar \
      /home/hadoop/spark_scripts/ads_battery_monitor.py

前置条件：
    1. Hive DWS 表 dws_charge_session_stats、dws_realtime_device_hour 已生成且有数据；
    2. Spark conf 下已有 hive-site.xml，Hive Metastore 9083 已启动；
    3. MySQL 驱动 jar 已放到 /home/hadoop/spark-3.3.0/jars/；
    4. MySQL 中已执行 sql/ads_battery_monitor.txt 建表。

配置通过环境变量提供（不要提交真实凭据）：
    MySQL 连接：CHARGER_MYSQL_HOST / CHARGER_MYSQL_PORT / CHARGER_MYSQL_DATABASE /
                CHARGER_MYSQL_USER / CHARGER_MYSQL_PASSWORD
    JDBC jar：MYSQL_JAR（默认 /home/hadoop/spark-3.3.0/jars/mysql-connector-j-8.3.0.jar）
    Metastore：HIVE_METASTORE_URIS（默认 thrift://master:9083）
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

MYSQL_TABLE = "ads_battery_monitor"

HIVE_SESSION_TABLE = "chargerdb.dws_charge_session_stats"
HIVE_HOUR_TABLE = "chargerdb.dws_realtime_device_hour"
HIVE_METASTORE_URIS = os.getenv("HIVE_METASTORE_URIS", "thrift://master:9083")

# ===================== 异常阈值（按当前样本 P99 设定，可环境变量覆盖） =====================
# 当前样本分布（Hive 实测）：
#   会话表：vdiff P99=0.049V、tdiff P99=3.84℃；
#   小时表：vdiff P99=0.049V、tdiff P99=4.00℃。
# 压差 / 温差统一取 0.049V / 3.8℃；若页面需要更多/更少异常，可调大/调小后重跑。
# 会话最高温度阈值按当前样本会话最高温度分布约 P99 设为 39.3℃。
# 小时 DWS 没有绝对最高温度字段，过温只在会话级判定。
VOLTAGE_DIFF_THRESHOLD = float(
    os.getenv("CHARGER_BATTERY_VDIFF_THRESHOLD", "0.049")
)
TEMP_DIFF_THRESHOLD = float(
    os.getenv("CHARGER_BATTERY_TDIFF_THRESHOLD", "3.8")
)
TEMP_MAX_THRESHOLD = float(
    os.getenv("CHARGER_BATTERY_TEMP_MAX_THRESHOLD", "39.3")
)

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
        .appName("ads_battery_monitor")
        .config("spark.jars", MYSQL_JAR)
        .config("hive.metastore.uris", HIVE_METASTORE_URIS)
        .enableHiveSupport()
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("WARN")

    try:
        # ===================== 1. 读取两张 Hive DWS =====================
        session_df = spark.sql(
            """
            SELECT
                session_id,
                record_cnt,
                soc_avg,
                soc_min,
                soc_max,
                max_voltage_diff,
                max_temp_diff,
                temp_max,
                temp_min,
                first_time,
                last_time,
                duration_min
            FROM chargerdb.dws_charge_session_stats
            WHERE session_id IS NOT NULL
            """
        )

        hour_df = spark.sql(
            """
            SELECT
                session_id,
                stat_date,
                stat_hour,
                record_cnt,
                avg_soc,
                max_voltage_diff,
                max_temp_diff,
                avg_current
            FROM chargerdb.dws_realtime_device_hour
            WHERE session_id IS NOT NULL
            """
        )

        session_df = session_df.cache()
        hour_df = hour_df.cache()
        session_rows = session_df.count()
        hour_rows = hour_df.count()
        print("=" * 60)
        print("读取 DWS：%s = %d 行；%s = %d 行" % (
            HIVE_SESSION_TABLE, session_rows, HIVE_HOUR_TABLE, hour_rows
        ))
        if session_rows == 0 or hour_rows == 0:
            raise RuntimeError(
                "电池监测 DWS 表无数据（%s=%d，%s=%d），请先完成 DWS 数据生成"
                % (HIVE_SESSION_TABLE, session_rows, HIVE_HOUR_TABLE, hour_rows)
            )

        # 两张 DWS 的粒度唯一性检查，避免写入 MySQL 主键冲突
        session_distinct = session_df.select("session_id").distinct().count()
        if session_distinct != session_rows:
            raise RuntimeError(
                "dws_charge_session_stats 的 session_id 不唯一：总行数=%d，去重后=%d"
                % (session_rows, session_distinct)
            )
        hour_distinct = (
            hour_df.select("session_id", "stat_date", "stat_hour")
            .distinct()
            .count()
        )
        if hour_distinct != hour_rows:
            raise RuntimeError(
                "dws_realtime_device_hour 的 (session_id, stat_date, stat_hour) 不唯一："
                "总行数=%d，去重后=%d" % (hour_rows, hour_distinct)
            )

        # ===================== 2. 统一列名后按 session_id 关联 =====================
        session_prepared = session_df.select(
            F.col("session_id").cast("bigint").alias("session_id"),
            F.col("record_cnt").cast("bigint").alias("session_record_cnt"),
            F.col("soc_avg").cast("double").alias("session_soc_avg"),
            F.col("soc_min").cast("double").alias("session_soc_min"),
            F.col("soc_max").cast("double").alias("session_soc_max"),
            F.col("max_voltage_diff").cast("double").alias("session_max_voltage_diff"),
            F.col("max_temp_diff").cast("double").alias("session_max_temp_diff"),
            F.col("temp_max").cast("double").alias("session_temp_max"),
            F.col("temp_min").cast("double").alias("session_temp_min"),
            F.col("first_time").cast("string").alias("first_time"),
            F.col("last_time").cast("string").alias("last_time"),
            F.col("duration_min").cast("double").alias("duration_min"),
        )

        hour_prepared = hour_df.select(
            F.col("session_id").cast("bigint").alias("session_id"),
            F.col("stat_date").cast("string").alias("stat_date"),
            F.col("stat_hour").cast("int").alias("stat_hour"),
            F.col("record_cnt").cast("bigint").alias("hour_record_cnt"),
            F.col("avg_soc").cast("double").alias("hour_avg_soc"),
            F.col("max_voltage_diff").cast("double").alias("hour_max_voltage_diff"),
            F.col("max_temp_diff").cast("double").alias("hour_max_temp_diff"),
            F.col("avg_current").cast("double").alias("hour_avg_current"),
        )

        joined = hour_prepared.join(session_prepared, on="session_id", how="left")

        unmatched_rows = joined.filter(F.col("session_record_cnt").isNull()).count()
        if unmatched_rows > 0:
            raise RuntimeError(
                "小时表有 %d 行无法在会话表按 session_id 匹配；"
                "为避免把缺失的会话数据写成正常，本脚本停止写入。"
                "请检查两张 DWS 是否来自同一次数据生成。" % unmatched_rows
            )
        print("关联检查通过：小时表的 session_id 全部能匹配会话表")

        # ===================== 3. 生成会话级/小时级异常标记 =====================
        session_voltage_bad = (
            F.col("session_max_voltage_diff") > F.lit(VOLTAGE_DIFF_THRESHOLD)
        )
        session_temp_bad = (
            F.col("session_max_temp_diff") > F.lit(TEMP_DIFF_THRESHOLD)
        )
        session_over_temp_bad = (
            F.col("session_temp_max") > F.lit(TEMP_MAX_THRESHOLD)
        )
        hour_voltage_bad = (
            F.col("hour_max_voltage_diff") > F.lit(VOLTAGE_DIFF_THRESHOLD)
        )
        hour_temp_bad = (
            F.col("hour_max_temp_diff") > F.lit(TEMP_DIFF_THRESHOLD)
        )

        ads = (
            joined
            .withColumn(
                "is_session_abnormal",
                F.when(
                    session_voltage_bad | session_temp_bad | session_over_temp_bad,
                    F.lit(1),
                )
                .otherwise(F.lit(0))
                .cast("tinyint"),
            )
            .withColumn(
                "session_abnormal_reason",
                F.when(
                    session_voltage_bad | session_temp_bad | session_over_temp_bad,
                    F.concat_ws(
                        "、",
                        F.when(session_voltage_bad, F.lit("压差偏高")),
                        F.when(session_temp_bad, F.lit("温差偏高")),
                        F.when(session_over_temp_bad, F.lit("过温")),
                    ),
                ).otherwise(F.lit(None).cast("string")),
            )
            .withColumn(
                "is_hour_abnormal",
                F.when(hour_voltage_bad | hour_temp_bad, F.lit(1))
                .otherwise(F.lit(0))
                .cast("tinyint"),
            )
            .withColumn(
                "hour_abnormal_reason",
                F.when(
                    hour_voltage_bad | hour_temp_bad,
                    F.concat_ws(
                        "、",
                        F.when(hour_voltage_bad, F.lit("压差偏高")),
                        F.when(hour_temp_bad, F.lit("温差偏高")),
                    ),
                ).otherwise(F.lit(None).cast("string")),
            )
        )

        # ===================== 4. 整理成与 MySQL 表一致的列和类型 =====================
        ads = (
            ads.select(
                F.col("session_id").cast("bigint").alias("session_id"),
                F.col("stat_date").cast("string").alias("stat_date"),
                F.col("stat_hour").cast("int").alias("stat_hour"),
                F.col("hour_record_cnt").cast("bigint").alias("hour_record_cnt"),
                F.round(F.col("hour_avg_soc"), 2).cast("decimal(6,2)").alias("hour_avg_soc"),
                F.round(F.col("hour_max_voltage_diff"), 3)
                .cast("decimal(10,3)")
                .alias("hour_max_voltage_diff"),
                F.round(F.col("hour_max_temp_diff"), 2)
                .cast("decimal(10,2)")
                .alias("hour_max_temp_diff"),
                F.round(F.col("hour_avg_current"), 2)
                .cast("decimal(10,2)")
                .alias("hour_avg_current"),
                F.col("session_record_cnt").cast("bigint").alias("session_record_cnt"),
                F.round(F.col("session_soc_avg"), 2)
                .cast("decimal(6,2)")
                .alias("session_soc_avg"),
                F.round(F.col("session_soc_min"), 2)
                .cast("decimal(6,2)")
                .alias("session_soc_min"),
                F.round(F.col("session_soc_max"), 2)
                .cast("decimal(6,2)")
                .alias("session_soc_max"),
                F.round(F.col("session_max_voltage_diff"), 3)
                .cast("decimal(10,3)")
                .alias("session_max_voltage_diff"),
                F.round(F.col("session_max_temp_diff"), 2)
                .cast("decimal(10,2)")
                .alias("session_max_temp_diff"),
                F.round(F.col("session_temp_max"), 2)
                .cast("decimal(6,2)")
                .alias("session_temp_max"),
                F.round(F.col("session_temp_min"), 2)
                .cast("decimal(6,2)")
                .alias("session_temp_min"),
                F.col("first_time").cast("string").alias("first_time"),
                F.col("last_time").cast("string").alias("last_time"),
                F.round(F.col("duration_min"), 2)
                .cast("decimal(10,2)")
                .alias("duration_min"),
                F.col("is_session_abnormal").cast("tinyint").alias("is_session_abnormal"),
                F.col("session_abnormal_reason").cast("string").alias("session_abnormal_reason"),
                F.col("is_hour_abnormal").cast("tinyint").alias("is_hour_abnormal"),
                F.col("hour_abnormal_reason").cast("string").alias("hour_abnormal_reason"),
            )
            .orderBy(F.col("stat_date").asc(), F.col("stat_hour").asc(), F.col("session_id").asc())
            .coalesce(1)
        )

        # ===================== 5. 写入前预览与对账 =====================
        ads = ads.cache()
        total_rows = ads.count()
        abnormal_sessions = (
            ads.filter(F.col("is_session_abnormal") == 1)
            .select("session_id")
            .distinct()
            .count()
        )
        abnormal_hours = (
            ads.filter(F.col("is_hour_abnormal") == 1)
            .select("stat_date", "stat_hour")
            .distinct()
            .count()
        )
        print("=" * 60)
        print("待写入 ads_battery_monitor 行数：%d" % total_rows)
        print("异常会话数：%d；异常小时数：%d" % (abnormal_sessions, abnormal_hours))
        print("异常阈值：压差 > %.3fV 或 温差 > %.2f℃；会话最高温度 > %.2f℃" % (
            VOLTAGE_DIFF_THRESHOLD, TEMP_DIFF_THRESHOLD, TEMP_MAX_THRESHOLD
        ))
        print("异常会话/小时示例：")
        ads.filter(
            (F.col("is_session_abnormal") == 1) | (F.col("is_hour_abnormal") == 1)
        ).show(10, truncate=False)

        # ===================== 6. 写入 MySQL（唯一 ADS 表） =====================
        write_mysql(ads, MYSQL_TABLE)
        print("写入完成：MySQL %s.%s" % (MYSQL_DB, MYSQL_TABLE))

        # ===================== 7. 回读验证 =====================
        check = read_mysql(spark, MYSQL_TABLE)
        print("MySQL %s 回读行数: %d" % (MYSQL_TABLE, check.count()))
        check.orderBy("stat_date", "stat_hour", "session_id").show(10, truncate=False)

    finally:
        spark.stop()


if __name__ == "__main__":
    main()
