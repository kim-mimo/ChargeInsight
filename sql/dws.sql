-- 汽车充电桩数据分析 DWS 数据聚合层脚本
-- 前置说明：ODS、DWD 层已全部执行完成，chargerdb 数据库已存在
-- 上游物理表：dwd_charging_order、dwd_charger_realtime、dwd_charger_station（均为 Parquet，非分区）
-- 字段口径：DWS 使用下划线命名；stat_date、stat_hour、district 等由 DWD 已有字段派生
USE chargerdb;

-- =====================================================
-- DWS表1：dws_order_station_day 充电站每日订单汇总表
-- 源表：dwd_charging_order
-- 聚合主题：充电站每日充电订单业务汇总
-- 聚合维度：stationId（输出别名 station_id）、created 的日期（派生 stat_date）
-- =====================================================
DROP TABLE IF EXISTS dws_order_station_day;
CREATE TABLE IF NOT EXISTS dws_order_station_day
(
  station_id        INT      COMMENT '充电站ID',
  stat_date         STRING   COMMENT '统计日期，格式yyyy-MM-dd',
  order_cnt         BIGINT   COMMENT '当日该站订单总数',
  total_kwh         DOUBLE   COMMENT '当日总充电量(kwh)',
  total_fee         DOUBLE   COMMENT '当日总充电费用(元)',
  avg_kwh           DOUBLE   COMMENT '单订单平均充电量(kwh)',
  avg_hours         DOUBLE   COMMENT '订单平均充电时长(小时)',
  weekday_order_cnt BIGINT   COMMENT '工作日订单数',
  weekend_order_cnt BIGINT   COMMENT '周末订单数',
  fee_order_cnt     BIGINT   COMMENT '产生费用的订单数'
)
COMMENT '充电站每日充电订单汇总表(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_order_station_day
SELECT
  stationId                                       AS station_id,
  DATE_FORMAT(created, 'yyyy-MM-dd')              AS stat_date,
  COUNT(*)                                        AS order_cnt,
  ROUND(SUM(kwhTotal), 2)                         AS total_kwh,
  ROUND(SUM(charging_fees), 2)                    AS total_fee,
  ROUND(AVG(kwhTotal), 2)                         AS avg_kwh,
  ROUND(AVG(chargeTimeHrs), 2)                    AS avg_hours,
  SUM(CASE WHEN week_flag = '工作日' THEN 1 ELSE 0 END) AS weekday_order_cnt,
  SUM(CASE WHEN week_flag = '周末' THEN 1 ELSE 0 END)   AS weekend_order_cnt,
  SUM(CASE WHEN charging_fees > 0 THEN 1 ELSE 0 END)    AS fee_order_cnt
FROM dwd_charging_order
GROUP BY stationId, DATE_FORMAT(created, 'yyyy-MM-dd');

-- 查看样例
SELECT * FROM dws_order_station_day LIMIT 20;

-- =====================================================
-- DWS表2：dws_order_user_behavior 用户行为汇总表
-- 源表：dwd_charging_order
-- 聚合主题：用户充电行为与平台偏好统计
-- 聚合维度：userId（输出别名 user_id）、platform
-- =====================================================
DROP TABLE IF EXISTS dws_order_user_behavior;
CREATE TABLE IF NOT EXISTS dws_order_user_behavior
(
  user_id     INT      COMMENT '用户ID',
  platform    STRING   COMMENT '用户使用平台 android/ios/web',
  order_cnt   BIGINT   COMMENT '订单总数',
  total_kwh   DOUBLE   COMMENT '总充电量(kwh)',
  total_fee   DOUBLE   COMMENT '总费用(元)',
  avg_fee     DOUBLE   COMMENT '平均单次费用(元)',
  avg_kwh     DOUBLE   COMMENT '平均单次电量(kwh)',
  active_days BIGINT   COMMENT '同一用户在同一平台有订单的不同日期数'
)
COMMENT '用户充电行为与平台偏好统计表(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_order_user_behavior
SELECT
  userId                                          AS user_id,
  platform,
  COUNT(*)                                        AS order_cnt,
  ROUND(SUM(kwhTotal), 2)                         AS total_kwh,
  ROUND(SUM(charging_fees), 2)                    AS total_fee,
  ROUND(AVG(charging_fees), 2)                    AS avg_fee,
  ROUND(AVG(kwhTotal), 2)                         AS avg_kwh,
  COUNT(DISTINCT DATE_FORMAT(created, 'yyyy-MM-dd')) AS active_days
FROM dwd_charging_order
GROUP BY userId, platform;

-- 查看样例
SELECT * FROM dws_order_user_behavior LIMIT 20;

-- =====================================================
-- DWS表3：dws_order_facility_benefit 设施类型效益汇总表
-- 源表：dwd_charging_order
-- 聚合主题：不同设施类型充电效益对比
-- 聚合维度：facilityType（输出别名 facility_type）
-- =====================================================
DROP TABLE IF EXISTS dws_order_facility_benefit;
CREATE TABLE IF NOT EXISTS dws_order_facility_benefit
(
  facility_type  INT      COMMENT '设施类型：1交流，2直流，3交直流一体，4其他',
  order_cnt      BIGINT   COMMENT '订单总数',
  total_kwh      DOUBLE   COMMENT '总充电量(kwh)',
  total_fee      DOUBLE   COMMENT '总充电费用(元)',
  avg_unit_price DOUBLE   COMMENT '平均单价(元/kwh)，总费用除以总电量的加权平均',
  avg_hours      DOUBLE   COMMENT '平均充电时长(小时)'
)
COMMENT '设施类型充电效益汇总表(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_order_facility_benefit
SELECT
  facilityType                                    AS facility_type,
  COUNT(*)                                        AS order_cnt,
  ROUND(SUM(kwhTotal), 2)                         AS total_kwh,
  ROUND(SUM(charging_fees), 2)                    AS total_fee,
  ROUND(SUM(charging_fees) / SUM(kwhTotal), 3)    AS avg_unit_price,
  ROUND(AVG(chargeTimeHrs), 2)                    AS avg_hours
FROM dwd_charging_order
GROUP BY facilityType;

-- 查看全部结果
SELECT * FROM dws_order_facility_benefit;

-- =====================================================
-- DWS表4：dws_order_time_pattern 时间规律汇总表
-- 源表：dwd_charging_order
-- 聚合主题：充电订单时间规律分析
-- 聚合维度：created 的日期（派生 stat_date）、week_flag、startTime（输出别名 start_hour）
-- =====================================================
DROP TABLE IF EXISTS dws_order_time_pattern;
CREATE TABLE IF NOT EXISTS dws_order_time_pattern
(
  stat_date   STRING COMMENT '统计日期 yyyy-MM-dd',
  week_flag   STRING COMMENT '工作日/周末',
  start_hour  INT    COMMENT '订单开始小时 0-23',
  order_cnt   BIGINT COMMENT '订单数量',
  total_kwh   DOUBLE COMMENT '总充电量(kwh)',
  total_fee   DOUBLE COMMENT '总充电费用(元)',
  avg_hours   DOUBLE COMMENT '平均充电时长(小时)'
)
COMMENT '充电订单时间规律汇总表(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_order_time_pattern
SELECT
  DATE_FORMAT(created, 'yyyy-MM-dd')              AS stat_date,
  week_flag,
  startTime                                       AS start_hour,
  COUNT(*)                                        AS order_cnt,
  ROUND(SUM(kwhTotal), 2)                         AS total_kwh,
  ROUND(SUM(charging_fees), 2)                    AS total_fee,
  ROUND(AVG(chargeTimeHrs), 2)                    AS avg_hours
FROM dwd_charging_order
GROUP BY DATE_FORMAT(created, 'yyyy-MM-dd'), week_flag, startTime;

-- 查看样例
SELECT * FROM dws_order_time_pattern LIMIT 20;

-- =====================================================
-- DWS表5：dws_charge_session_stats 充电会话过程统计表
-- 源表：dwd_charger_realtime
-- 聚合主题：单次充电会话电池工况统计
-- 聚合维度：esd（输出别名 session_id）
-- =====================================================
DROP TABLE IF EXISTS dws_charge_session_stats;
CREATE TABLE IF NOT EXISTS dws_charge_session_stats
(
  session_id        INT      COMMENT '充电会话ID(原始esd)',
  record_cnt        BIGINT   COMMENT '该会话采样总条数',
  soc_avg           DOUBLE   COMMENT '会话平均SOC(%)',
  soc_max           DOUBLE   COMMENT '会话最大SOC(%)',
  soc_min           DOUBLE   COMMENT '会话最小SOC(%)',
  voltage_avg       DOUBLE   COMMENT '会话平均电池组电压(V)',
  current_avg       DOUBLE   COMMENT '会话平均充放电电流(A)，保留正负号',
  max_cell_voltage  DOUBLE   COMMENT '会话内观测到的最高单体电压(V)',
  min_cell_voltage  DOUBLE   COMMENT '会话内观测到的最低单体电压(V)',
  max_voltage_diff  DOUBLE   COMMENT '最大单体压差(V)，同一采样记录压差的最大值',
  temp_max          DOUBLE   COMMENT '会话最高温度(℃)',
  temp_min          DOUBLE   COMMENT '会话最低温度(℃)',
  max_temp_diff     DOUBLE   COMMENT '最大温差(℃)，同一采样记录温差的最大值',
  first_time        STRING   COMMENT '会话最早采样时间，yyyy-MM-dd HH:mm:ss',
  last_time         STRING   COMMENT '会话最晚采样时间，yyyy-MM-dd HH:mm:ss',
  duration_min      DOUBLE   COMMENT '会话持续时长(分钟)，last_time减first_time'
)
COMMENT '充电会话电池工况统计表(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_charge_session_stats
SELECT
  esd                                                                 AS session_id,
  COUNT(*)                                                            AS record_cnt,
  ROUND(AVG(soc), 2)                                                   AS soc_avg,
  ROUND(MAX(soc), 2)                                                   AS soc_max,
  ROUND(MIN(soc), 2)                                                   AS soc_min,
  ROUND(AVG(pack_voltage), 2)                                          AS voltage_avg,
  ROUND(AVG(charge_current), 2)                                        AS current_avg,
  ROUND(MAX(max_cell_voltage), 2)                                      AS max_cell_voltage,
  ROUND(MIN(min_cell_voltage), 2)                                      AS min_cell_voltage,
  ROUND(MAX(max_cell_voltage - min_cell_voltage), 3)                   AS max_voltage_diff,
  ROUND(MAX(max_temperature), 2)                                       AS temp_max,
  ROUND(MIN(min_temperature), 2)                                       AS temp_min,
  ROUND(MAX(max_temperature - min_temperature), 2)                     AS max_temp_diff,
  DATE_FORMAT(MIN(record_time), 'yyyy-MM-dd HH:mm:ss')                 AS first_time,
  DATE_FORMAT(MAX(record_time), 'yyyy-MM-dd HH:mm:ss')                 AS last_time,
  ROUND((UNIX_TIMESTAMP(MAX(record_time)) - UNIX_TIMESTAMP(MIN(record_time))) / 60.0, 1) AS duration_min
FROM dwd_charger_realtime
GROUP BY esd;

-- 查看样例
SELECT * FROM dws_charge_session_stats LIMIT 20;

-- =====================================================
-- DWS表6：dws_realtime_device_hour 实时设备小时监测汇总表
-- 源表：dwd_charger_realtime
-- 聚合主题：设备分小时电池状态监测
-- 聚合维度：esd（输出别名 session_id）、record_time 的日期和小时（派生 stat_date、stat_hour）
-- =====================================================
DROP TABLE IF EXISTS dws_realtime_device_hour;
CREATE TABLE IF NOT EXISTS dws_realtime_device_hour
(
  session_id       INT    COMMENT '充电会话ID(原始esd)',
  stat_date        STRING COMMENT '采样日期 yyyy-MM-dd',
  stat_hour        INT    COMMENT '采样小时 0-23',
  record_cnt       BIGINT COMMENT '该会话该小时采样条数',
  avg_soc          DOUBLE COMMENT '平均SOC(%)',
  max_voltage_diff DOUBLE COMMENT '最大单体压差(V)，同一采样记录压差的最大值',
  max_temp_diff    DOUBLE COMMENT '最大温差(℃)，同一采样记录温差的最大值',
  avg_current      DOUBLE COMMENT '平均充放电电流(A)，保留正负号'
)
COMMENT '设备小时级电池状态监测汇总(DWS)'
STORED AS PARQUET;

INSERT OVERWRITE TABLE dws_realtime_device_hour
SELECT
  esd                                                  AS session_id,
  DATE_FORMAT(record_time, 'yyyy-MM-dd')               AS stat_date,
  HOUR(record_time)                                    AS stat_hour,
  COUNT(*)                                             AS record_cnt,
  ROUND(AVG(soc), 2)                                    AS avg_soc,
  ROUND(MAX(max_cell_voltage - min_cell_voltage), 3)    AS max_voltage_diff,
  ROUND(MAX(max_temperature - min_temperature), 2)      AS max_temp_diff,
  ROUND(AVG(charge_current), 2)                         AS avg_current
FROM dwd_charger_realtime
GROUP BY esd, DATE_FORMAT(record_time, 'yyyy-MM-dd'), HOUR(record_time);

-- 查看样例
SELECT * FROM dws_realtime_device_hour LIMIT 20;

-- =====================================================
-- DWS表7：dws_station_facility_stats 充电站设施类型汇总表
-- 源表：dwd_charger_station
-- 聚合主题：不同区域、不同设施类型充电站整体分布统计
-- 聚合维度：district（由 address 派生）、facilityType（输出别名 facility_type）
-- =====================================================
DROP TABLE IF EXISTS dws_station_facility_stats;
CREATE TABLE IF NOT EXISTS dws_station_facility_stats
(
  district      STRING COMMENT '所属行政区，由address提取，提取失败记为未知',
  facility_type INT    COMMENT '设施类型：1交流，2直流，3交直流一体，4其他',
  station_cnt   BIGINT COMMENT '该区该类型充电站总数量',
  device_total  BIGINT COMMENT '该区该类型设备总数量',
  max_device    INT    COMMENT '该区该类型单站最多设备台数',
  location_cnt  BIGINT COMMENT '该区该类型覆盖地点数量，组内locationId去重计数'
)
COMMENT '充电站区域-设施类型分布汇总表(DWS)'
STORED AS PARQUET;

WITH station AS (
  SELECT
    stationId,
    facilityType,
    device_count,
    locationId,
    CASE WHEN REGEXP_EXTRACT(address, '郑州市(.+?区)', 1) = '' THEN '未知'
         ELSE REGEXP_EXTRACT(address, '郑州市(.+?区)', 1) END AS district
  FROM dwd_charger_station
)
INSERT OVERWRITE TABLE dws_station_facility_stats
SELECT
  district,
  facilityType               AS facility_type,
  COUNT(*)                   AS station_cnt,
  SUM(device_count)          AS device_total,
  MAX(device_count)          AS max_device,
  COUNT(DISTINCT locationId) AS location_cnt
FROM station
GROUP BY district, facilityType;

-- 查看全部区域设施统计
SELECT * FROM dws_station_facility_stats ORDER BY district, facility_type;

-- =====================================================
-- DWS层统一质量校验：各主题的订单数、记录数、主键数应与 DWD 对账一致
-- =====================================================
-- 订单主题：四张 DWS 表的 order_cnt 之和均应与 DWD 订单明细数相等
SELECT 'dwd_charging_order' AS data_set, COUNT(*) AS row_cnt FROM dwd_charging_order
UNION ALL SELECT 'dws_order_station_day', SUM(order_cnt) FROM dws_order_station_day
UNION ALL SELECT 'dws_order_user_behavior', SUM(order_cnt) FROM dws_order_user_behavior
UNION ALL SELECT 'dws_order_facility_benefit', SUM(order_cnt) FROM dws_order_facility_benefit
UNION ALL SELECT 'dws_order_time_pattern', SUM(order_cnt) FROM dws_order_time_pattern;

-- 实时主题：两张 DWS 表的 record_cnt 之和均应与 DWD 实时记录数相等
SELECT 'dwd_charger_realtime' AS data_set, COUNT(*) AS row_cnt FROM dwd_charger_realtime
UNION ALL SELECT 'dws_charge_session_stats.record_cnt', SUM(record_cnt) FROM dws_charge_session_stats
UNION ALL SELECT 'dws_realtime_device_hour.record_cnt', SUM(record_cnt) FROM dws_realtime_device_hour;

-- 会话数：dws_charge_session_stats 行数应等于 DWD 实时表的去重 esd 数
SELECT 'dwd_charger_realtime_distinct_esd' AS data_set, COUNT(DISTINCT esd) AS row_cnt FROM dwd_charger_realtime
UNION ALL SELECT 'dws_charge_session_stats.session_cnt', COUNT(*) FROM dws_charge_session_stats;

-- 站点主题：站点数、设备总数分别与 DWD 站点表对账
SELECT 'dwd_charger_station.station_cnt' AS data_set, COUNT(*) AS metric_value FROM dwd_charger_station
UNION ALL SELECT 'dws_station_facility_stats.station_cnt', SUM(station_cnt) FROM dws_station_facility_stats
UNION ALL SELECT 'dwd_charger_station.device_total', SUM(device_count) FROM dwd_charger_station
UNION ALL SELECT 'dws_station_facility_stats.device_total', SUM(device_total) FROM dws_station_facility_stats;
