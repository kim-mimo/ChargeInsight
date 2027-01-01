-- 充电订单：ods_charger_order → dwd_charging_order（Parquet，非分区）
USE chargerdb;

SET mapreduce.map.memory.mb=2048;
SET mapreduce.reduce.memory.mb=2048;
SET mapreduce.map.java.opts=-Xmx1600m;
SET mapreduce.reduce.java.opts=-Xmx1600m;

CREATE TABLE IF NOT EXISTS dwd_charging_order (
                                                  sessionId INT,
                                                  kwhTotal DECIMAL(18,2),
                                                  charging_fees DECIMAL(18,2),
                                                  created TIMESTAMP,
                                                  ended TIMESTAMP,
                                                  startTime INT,
                                                  endTime INT,
                                                  chargeTimeHrs DOUBLE,
                                                  weekday STRING,
                                                  week_flag STRING,
                                                  platform STRING,
                                                  userId INT,
                                                  stationId INT,
                                                  locationId INT,
                                                  managerVehicle INT,
                                                  facilityType INT
)
    STORED AS PARQUET;

-- 规则1～3：四类 ID 为固定位数正整数；设施类型仅限 1～4；充电量必须大于 0
WITH ids AS (
    SELECT *
    FROM ods_charger_order
    WHERE CAST(sessionId AS STRING) RLIKE '^[1-9][0-9]{6}$'
      AND CAST(userId AS STRING) RLIKE '^[1-9][0-9]{7}$'
      AND CAST(stationId AS STRING) RLIKE '^[1-9][0-9]{5}$'
      AND CAST(locationId AS STRING) RLIKE '^[1-9][0-9]{5}$'
      AND CAST(facilityType AS DOUBLE) IN (1, 2, 3, 4)
      AND CAST(kwhTotal AS DECIMAL(18,4)) > 0
),
     strings AS (
         SELECT *,
                TRIM(CAST(created AS STRING)) AS created_0,
                TRIM(CAST(ended AS STRING)) AS ended_0
         FROM ids
     ),
-- 规则4：年份前两位为 00 时替换为 20；正常年份原样保留
     times AS (
         SELECT *,
                CASE WHEN SUBSTR(created_0, 1, 2) = '00'
                         THEN CONCAT('20', SUBSTR(created_0, 3))
                     ELSE created_0 END AS created_s,
                CASE WHEN SUBSTR(ended_0, 1, 2) = '00'
                         THEN CONCAT('20', SUBSTR(ended_0, 3))
                     ELSE ended_0 END AS ended_s
         FROM strings
     ),
-- 转为时间戳，无法解析的时间为 NULL
     parsed AS (
         SELECT *,
                CAST(created_s AS TIMESTAMP) AS created_ts,
                CAST(ended_s AS TIMESTAMP) AS ended_ts
         FROM times
     ),
-- 规则5：按修正后的时间算跨度；仅保留 0 < 时长 ≤ 24 小时
     in_range AS (
         SELECT *,
                (UNIX_TIMESTAMP(ended_ts) - UNIX_TIMESTAMP(created_ts)) / 3600.0 AS span_h,
                CAST(chargeTimeHrs AS DOUBLE) AS raw_hours
         FROM parsed
         WHERE created_ts IS NOT NULL
           AND ended_ts IS NOT NULL
           AND UNIX_TIMESTAMP(ended_ts) - UNIX_TIMESTAMP(created_ts) BETWEEN 1 AND 86400
     ),
-- 规则8：统计星期布尔列中 1 的个数，并检查七列是否均为 0/1
     flags AS (
         SELECT *,
                (CASE WHEN CAST(Mon AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Tues AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Wed AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Thurs AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Fri AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Sat AS DOUBLE) = 1 THEN 1 ELSE 0 END
                    + CASE WHEN CAST(Sun AS DOUBLE) = 1 THEN 1 ELSE 0 END) AS flag_ones,
                CASE WHEN CAST(Mon AS DOUBLE) IN (0, 1)
                    AND CAST(Tues AS DOUBLE) IN (0, 1)
                    AND CAST(Wed AS DOUBLE) IN (0, 1)
                    AND CAST(Thurs AS DOUBLE) IN (0, 1)
                    AND CAST(Fri AS DOUBLE) IN (0, 1)
                    AND CAST(Sat AS DOUBLE) IN (0, 1)
                    AND CAST(Sun AS DOUBLE) IN (0, 1) THEN 1 ELSE 0 END AS flags_valid
         FROM in_range
     ),
-- 规则8：恰好一个 1 时以布尔列为准；全 0、多个 1 或非法值用原 weekday 兜底
     resolved AS (
         SELECT *,
                CASE WHEN flags_valid = 1 AND flag_ones = 1 THEN
                         CASE WHEN CAST(Mon AS DOUBLE) = 1 THEN 'Mon'
                              WHEN CAST(Tues AS DOUBLE) = 1 THEN 'Tue'
                              WHEN CAST(Wed AS DOUBLE) = 1 THEN 'Wed'
                              WHEN CAST(Thurs AS DOUBLE) = 1 THEN 'Thu'
                              WHEN CAST(Fri AS DOUBLE) = 1 THEN 'Fri'
                              WHEN CAST(Sat AS DOUBLE) = 1 THEN 'Sat'
                              WHEN CAST(Sun AS DOUBLE) = 1 THEN 'Sun'
                             END
                     ELSE TRIM(CAST(weekday AS STRING))
                    END AS weekday_ok
         FROM flags
     )
INSERT OVERWRITE TABLE dwd_charging_order
SELECT *
FROM (
         SELECT CAST(sessionId AS INT),
                CAST(ROUND(CAST(kwhTotal AS DECIMAL(18,4)), 2) AS DECIMAL(18,2)),
                -- 规则10：最后统一按“总电量 × 设施类型单价”重算，四舍五入保留 2 位
                -- 单价：1 交流 1.5；2 直流 2.0；3 交直流一体 1.8；4 其他 1.9
                CAST(ROUND(CAST(kwhTotal AS DECIMAL(18,4)) *
                           CASE CAST(facilityType AS DOUBLE)
                               WHEN 1 THEN 1.5
                               WHEN 2 THEN 2.0
                               WHEN 3 THEN 1.8
                               ELSE 1.9
                               END, 2) AS DECIMAL(18,2)),
                created_ts,
                ended_ts,
                -- 规则6：开始、结束小时越界时，用修正后时间的小时数覆盖；相等保留
                CASE WHEN CAST(startTime AS INT) BETWEEN 0 AND 23
                         THEN CAST(startTime AS INT) ELSE HOUR(created_ts) END,
                CASE WHEN CAST(endTime AS INT) BETWEEN 0 AND 23
                         THEN CAST(endTime AS INT) ELSE HOUR(ended_ts) END,
                -- 规则7：时长空、≤ 0 或 > 24 时，用修正后起止时间重算实际小时数
                CASE WHEN raw_hours > 0 AND raw_hours <= 24 THEN raw_hours ELSE span_h END,
                weekday_ok,
                -- 规则9：周六、周日为周末，其余为工作日
                CASE WHEN weekday_ok IN ('Sat', 'Sun') THEN '周末' ELSE '工作日' END,
                CAST(platform AS STRING),
                CAST(userId AS INT),
                CAST(stationId AS INT),
                CAST(locationId AS INT),
                CAST(managerVehicle AS INT),
                CAST(facilityType AS INT)
         FROM resolved
         -- 兜底后仍不是合法星期值的记录剔除
         WHERE weekday_ok IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')
     ) t;




-- 实时监测：ods_charger_realtime → dwd_charger_realtime（Parquet）
USE chargerdb;

CREATE TABLE IF NOT EXISTS dwd_charger_realtime (
                                                    esd INT,
                                                    record_time TIMESTAMP,
                                                    soc DOUBLE,
                                                    pack_voltage DOUBLE,
                                                    charge_current DOUBLE,
                                                    max_cell_voltage DOUBLE,
                                                    min_cell_voltage DOUBLE,
                                                    max_temperature INT,
                                                    min_temperature INT,
                                                    available_energy DOUBLE,
                                                    available_capacity DOUBLE
)
    STORED AS PARQUET;

WITH base AS (
    SELECT CAST(esd AS STRING) AS esd_s,
           TRIM(CAST(record_time AS STRING)) AS record_time_s,
           CAST(soc AS DOUBLE) AS soc,
           CAST(pack_voltage AS DOUBLE) AS pack_voltage,
           CAST(charge_current AS DOUBLE) AS charge_current,
           CAST(max_cell_voltage AS DOUBLE) AS max_cell_voltage,
           CAST(min_cell_voltage AS DOUBLE) AS min_cell_voltage,
           CAST(max_temperature AS DOUBLE) AS max_temperature,
           CAST(min_temperature AS DOUBLE) AS min_temperature,
           CAST(available_energy AS DOUBLE) AS available_energy,
           CAST(available_capacity AS DOUBLE) AS available_capacity
    FROM ods_charger_realtime
    WHERE esd IS NOT NULL
      AND record_time IS NOT NULL
),
     typed AS (
         SELECT *,
                CAST(esd_s AS INT) AS esd,
                CAST(record_time_s AS TIMESTAMP) AS record_time,
                available_capacity * pack_voltage / 1000 AS formula_energy
         FROM base
         WHERE esd_s RLIKE '^[1-9][0-9]{6}$'
           AND record_time_s RLIKE '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$'
     ),
     joined AS (
         SELECT t.*
         FROM typed t
                  JOIN dwd_charging_order o ON t.esd = o.sessionId
         WHERE t.record_time BETWEEN o.created AND o.ended
           AND t.soc BETWEEN 0 AND 100
           AND t.soc > 0
           AND t.pack_voltage BETWEEN 200 AND 800
           AND t.charge_current IS NOT NULL
           AND ABS(t.charge_current) <= 500
           AND t.max_cell_voltage BETWEEN 0.5 AND 10
           AND t.min_cell_voltage BETWEEN 0.5 AND 10
           AND t.max_cell_voltage >= t.min_cell_voltage
           AND t.max_temperature BETWEEN -40 AND 100
           AND t.min_temperature BETWEEN -40 AND 100
           AND t.max_temperature >= t.min_temperature
           AND t.available_energy BETWEEN 5 AND 80
           AND t.available_energy / t.soc BETWEEN 0.3 AND 0.75
           AND t.available_capacity BETWEEN 20 AND 100
           AND ABS(t.formula_energy - t.available_energy) / t.available_energy <= 0.05
     ),
     dedup AS (
         SELECT *,
                ROW_NUMBER() OVER (PARTITION BY esd, record_time ORDER BY record_time) AS rn
         FROM joined
     ),
     trend AS (
         SELECT *,
                LAG(soc) OVER (PARTITION BY esd ORDER BY record_time) AS prev_soc
         FROM dedup
         WHERE rn = 1
     )
INSERT OVERWRITE TABLE dwd_charger_realtime
SELECT esd,
       record_time,
       ROUND(soc, 2),
       ROUND(pack_voltage, 2),
       ROUND(charge_current, 2),
       ROUND(max_cell_voltage, 3),
       ROUND(min_cell_voltage, 3),
       CAST(ROUND(max_temperature) AS INT),
       CAST(ROUND(min_temperature) AS INT),
       ROUND(available_energy, 2),
       ROUND(available_capacity, 2)
FROM trend
WHERE prev_soc IS NULL OR soc <= prev_soc;


-- 充电站点：ods_charger_station → dwd_charger_station（Parquet）
USE chargerdb;

CREATE TABLE IF NOT EXISTS dwd_charger_station (
                                                   stationId INT,
                                                   locationId INT,
                                                   facilityType INT,
                                                   station_name STRING,
                                                   address STRING,
                                                   device_count INT,
                                                   open_time STRING,
                                                   update_time STRING
)
    STORED AS PARQUET;

-- 统一类型；站名、地址及时间字段去除首尾空格
WITH base AS (
    SELECT CAST(stationId AS STRING) AS stationId_s,
           CAST(locationId AS STRING) AS locationId_s,
           CAST(facilityType AS DOUBLE) AS facilityType_d,
           TRIM(CAST(station_name AS STRING)) AS station_name_t,
           TRIM(CAST(address AS STRING)) AS address_t,
           CAST(device_count AS DOUBLE) AS device_count_d,
           TRIM(CAST(open_time AS STRING)) AS open_time_t,
           TRIM(CAST(update_time AS STRING)) AS update_time_t
    FROM ods_charger_station
),
-- 规则6：设备数量转为整数并准备整数性校验
-- 规则7：open_time 必须符合 HH:mm-HH:mm，起止时间合法，结束可为 24:00
-- 规则8：update_time 兼容 / 与 - 分隔
     prepared AS (
         SELECT *,
                CAST(device_count_d AS INT) AS device_count_i,
                CASE WHEN open_time_t RLIKE '^(([01][0-9]|2[0-3]):[0-5][0-9])-(24:00|([01][0-9]|2[0-3]):[0-5][0-9])$'
                         THEN open_time_t END AS open_time_ok,
                REGEXP_REPLACE(update_time_t, '/', '-') AS update_date_s
         FROM base
     ),
-- 规则8：拆分年、月、日，兼容 yyyy/M/d 与 yyyy-MM-dd
     date_parts AS (
         SELECT *,
                REGEXP_EXTRACT(update_date_s, '^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$', 1) AS y,
                REGEXP_EXTRACT(update_date_s, '^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$', 2) AS m,
                REGEXP_EXTRACT(update_date_s, '^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$', 3) AS d
         FROM prepared
         WHERE update_date_s RLIKE '^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$'
     ),
-- 规则8：月日补零后转为 DATE；非法日期转换结果为 NULL
     parsed AS (
         SELECT *,
                CAST(CONCAT(y, '-', LPAD(m, 2, '0'), '-', LPAD(d, 2, '0')) AS DATE) AS update_date
         FROM date_parts
     ),
     valid AS (
         SELECT *
         FROM parsed
         -- 规则1、2：stationId、locationId 均为固定 6 位正整数
         WHERE stationId_s RLIKE '^[1-9][0-9]{5}$'
           AND locationId_s RLIKE '^[1-9][0-9]{5}$'
           -- 规则3：设施类型仅限 1～4
           AND facilityType_d IN (1, 2, 3, 4)
           -- 规则4、5：站名、地址去空格后必须非空（空地址直接删除）
           AND station_name_t <> ''
           AND address_t <> ''
           -- 规则6：设备数量为正整数且在 1～100 内
           AND device_count_d = device_count_i
           AND device_count_i BETWEEN 1 AND 100
           -- 规则7、8：运营时间和更新日期必须合法
           AND open_time_ok IS NOT NULL
           AND update_date IS NOT NULL
     ),
-- 规则9：按 stationId 分组，按 update_time 降序编号，保留最新一条
     ranked AS (
         SELECT *,
                ROW_NUMBER() OVER (PARTITION BY stationId_s ORDER BY update_date DESC) AS rn
         FROM valid
     )
INSERT OVERWRITE TABLE dwd_charger_station
SELECT CAST(stationId_s AS INT),
       CAST(locationId_s AS INT),
       CAST(facilityType_d AS INT),
       station_name_t,
       address_t,
       device_count_i,
       open_time_ok,
       -- 规则8：统一输出 yyyy-MM-dd 格式
       DATE_FORMAT(update_date, 'yyyy-MM-dd')
FROM ranked
WHERE rn = 1;


USE chargerdb;

-- 查看并对比 ods_charger_order 与 dwd_charging_order;
-- 总行数
SELECT COUNT(*) AS total_rows FROM ods_charger_order;
SELECT COUNT(*) AS total_rows FROM dwd_charging_order;
-- 看前 10 行数据
SELECT * FROM ods_charger_order LIMIT 10;
SELECT * FROM dwd_charging_order LIMIT 10;


-- 查看并对比 ods_charger_realtime 与 dwd_charger_realtime
-- 总行数
SELECT COUNT(*) FROM ods_charger_realtime;
SELECT COUNT(*) FROM dwd_charger_realtime;
-- 看前 10 行数据
SELECT * FROM ods_charger_realtime LIMIT 10;
SELECT * FROM dwd_charger_realtime LIMIT 10;

-- 查看并对比 ods_charger_realtime 与 dwd_charger_realtime
-- 总行数
SELECT COUNT(*) FROM ods_charger_station;
SELECT COUNT(*) FROM dwd_charger_station;
-- 看前 10 行数据
SELECT * FROM ods_charger_station LIMIT 10;
SELECT * FROM dwd_charger_station LIMIT 10;
