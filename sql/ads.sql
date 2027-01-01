-- 1. 新建 MySQL 应用数据库，用于存放 ADS 结果
CREATE DATABASE IF NOT EXISTS charger_ads
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_general_ci;

USE charger_ads;

-- 2. 新建站点运营分析 ADS 表（方向1）：
-- 每个充电站一行，保存全周期运营汇总
DROP TABLE IF EXISTS ads_station_operation;

CREATE TABLE IF NOT EXISTS ads_station_operation (
                                                     station_id         INT           NOT NULL COMMENT '充电站ID',
                                                     station_name       VARCHAR(128)  COMMENT '充电站名称',
                                                     district           VARCHAR(32)   COMMENT '所属行政区',
                                                     address            VARCHAR(255)  COMMENT '充电站详细地址',
                                                     location_id        INT           COMMENT '位置区域ID',
                                                     facility_type      INT           COMMENT '设施类型：1交流，2直流，3交直流一体，4其他',
                                                     device_count       INT           COMMENT '该站设备数量',
                                                     order_cnt          BIGINT        COMMENT '全周期订单总数',
                                                     total_kwh          DECIMAL(18,2) COMMENT '全周期总充电量(kwh)',
                                                     total_fee          DECIMAL(18,2) COMMENT '全周期总充电费用(元)',
                                                     avg_kwh            DECIMAL(18,2) COMMENT '平均单次充电量(kwh)',
                                                     weekday_order_cnt  BIGINT        COMMENT '工作日订单数',
                                                     weekend_order_cnt  BIGINT        COMMENT '周末订单数',
                                                     fee_order_cnt      BIGINT        COMMENT '有费用订单数',
                                                     kwh_rank           INT           COMMENT '按总充电量降序的排名',
                                                     fee_rank           INT           COMMENT '按总费用降序的排名',
                                                     order_rank         INT           COMMENT '按订单数降序的排名',
                                                     PRIMARY KEY (station_id),
                                                     KEY idx_district (district),
                                                     KEY idx_kwh_rank (kwh_rank),
                                                     KEY idx_fee_rank (fee_rank),
                                                     KEY idx_order_rank (order_rank)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_general_ci
    COMMENT='站点运营分析ADS表';


SELECT * FROM  ads_station_operation LIMIT 10;


-- 业务方向：用户行为分析（方向 2）
-- 数据来源：chargerdb.dws_order_user_behavior
-- 目标数据库：charger_ads
-- 目标表：ads_user_behavior
-- 数据粒度：user_id × platform
-- 口径说明：核心字段沿用 DWS 字段名和口径，不新增 DWS 之外的字段。

USE charger_ads;

-- 1. 创建用户行为 ADS 表
DROP TABLE IF EXISTS ads_user_behavior;

CREATE TABLE IF NOT EXISTS ads_user_behavior (
                                                 user_id      BIGINT        COMMENT '用户ID',
                                                 platform     VARCHAR(20)   COMMENT '使用平台：android/ios/web',
                                                 order_cnt    BIGINT        COMMENT '订单总数（充电频次）',
                                                 total_kwh    DECIMAL(18,2) COMMENT '总充电量（kWh）',
                                                 total_fee    DECIMAL(18,2) COMMENT '总充电费用（元）',
                                                 avg_fee      DECIMAL(18,2) COMMENT '平均单次费用（元）',
                                                 avg_kwh      DECIMAL(18,2) COMMENT '平均单次电量（kWh）',
                                                 active_days  BIGINT        COMMENT '活跃天数：同一用户在同一平台有订单的不同日期数',
                                                 PRIMARY KEY (user_id, platform)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
    COMMENT = '用户行为分析 ADS 表（用户×平台粒度）';

-- 2. 建表结果检查（可选）
SHOW CREATE TABLE ads_user_behavior;

SELECT * FROM ads_user_behavior LIMIT 20;


-- 业务方向：设施类型效益分析（方向 3）
-- 数据来源：chargerdb.dws_order_facility_benefit
-- 目标数据库：charger_ads
-- 目标表：ads_facility_benefit
-- 数据粒度：facility_type
-- 口径说明：核心字段沿用 DWS 字段名和口径；facility_name 及单均、占比、
-- 排名等字段为 ADS 层派生指标，不改变 DWS 核心指标口径。


USE charger_ads;

-- 1. 创建设施类型效益 ADS 表
--    说明：表存在则删除后重建。
DROP TABLE IF EXISTS ads_facility_benefit;

CREATE TABLE IF NOT EXISTS ads_facility_benefit (
                                                    facility_type   INT           NOT NULL                COMMENT '设施类型编码：1 交流电，2 直流电，3 交直流一体，4 其他类',
                                                    facility_name   VARCHAR(20)   NOT NULL                COMMENT '设施类型名称：交流电/直流电/交直流一体/其他类',
                                                    order_cnt       BIGINT        NOT NULL DEFAULT 0      COMMENT '订单数',
                                                    total_kwh       DECIMAL(18,2) NOT NULL DEFAULT 0.00   COMMENT '总充电量（kWh）',
                                                    total_fee       DECIMAL(18,2) NOT NULL DEFAULT 0.00   COMMENT '总充电费用（元）',
                                                    avg_unit_price  DECIMAL(10,4) NOT NULL DEFAULT 0.0000 COMMENT '平均单价（元/kWh），加权平均=总费用/总电量',
                                                    avg_hours       DECIMAL(10,2) NOT NULL DEFAULT 0.00   COMMENT '平均充电时长（小时）',
                                                    avg_kwh         DECIMAL(10,2) DEFAULT NULL            COMMENT '单均电量（kWh/单）=总电量/订单数',
                                                    avg_fee         DECIMAL(10,2) DEFAULT NULL            COMMENT '单均费用（元/单）=总费用/订单数',
                                                    kwh_share       DECIMAL(6,2)  DEFAULT NULL            COMMENT '电量占比（%），分母为全部设施类型合计',
                                                    fee_share       DECIMAL(6,2)  DEFAULT NULL            COMMENT '费用占比（%），分母为全部设施类型合计',
                                                    order_share     DECIMAL(6,2)  DEFAULT NULL            COMMENT '订单占比（%），分母为全部设施类型合计',
                                                    kwh_rank        INT           DEFAULT NULL            COMMENT '电量排名，1 为最高',
                                                    fee_rank        INT           DEFAULT NULL            COMMENT '费用排名，1 为最高',
                                                    etl_time        DATETIME      DEFAULT NULL            COMMENT 'ETL 写入时间',
                                                    PRIMARY KEY (facility_type)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
    COMMENT = '设施类型效益分析 ADS 表';

-- 2. 建表结果检查与对账（可选）
SELECT * FROM ads_facility_benefit ORDER BY facility_type;

SELECT SUM(order_cnt) AS ads_total_order,
       SUM(total_kwh) AS ads_total_kwh,
       SUM(total_fee) AS ads_total_fee
FROM ads_facility_benefit;

-- 业务方向：时间规律分析（方向 4）
-- 数据来源：chargerdb.dws_order_time_pattern
-- 目标数据库：charger_ads
-- 目标表：ads_time_pattern
-- 数据粒度：stat_date × week_flag × start_hour（与 DWS 保持一致）
-- 设计说明：
--   1. 保留 stat_date，既可按日查看趋势，也可按日期类型和小时汇总画像；
--   2. 不再预生成 48 行并补零，工作日/周末 × 24 小时画像在查询时聚合得到；
--   3. order_ratio、peak_tag 依赖整周或全周期比较，不存入按日明细，
--      这类指标应在查询或可视化层按明确口径计算；
--   4. order_cnt/total_kwh/total_fee/avg_hours 沿用 DWS 字段口径，
--      hour_slot/time_period/kwh_per_order/fee_per_order 为 ADS 派生字段。

USE charger_ads;

-- 1. 创建时间规律 ADS 表
DROP TABLE IF EXISTS ads_time_pattern;

CREATE TABLE IF NOT EXISTS ads_time_pattern (
                                                stat_date      DATE             NOT NULL              COMMENT '统计日期，格式 yyyy-MM-dd',
                                                week_flag      VARCHAR(10)      NOT NULL              COMMENT '日期类型：工作日/周末',
                                                start_hour     TINYINT UNSIGNED NOT NULL              COMMENT '开始充电小时：0-23',
                                                hour_slot      VARCHAR(11)      NOT NULL              COMMENT '小时时段，如 10:00-11:00',
                                                time_period    VARCHAR(10)      NOT NULL              COMMENT '固定时段分类：凌晨低谷/早高峰/日间平峰/晚高峰/夜间',
                                                order_cnt      BIGINT           NOT NULL DEFAULT 0    COMMENT '订单总数',
                                                total_kwh      DECIMAL(18,2)    NOT NULL DEFAULT 0.00 COMMENT '总充电量（kWh）',
                                                total_fee      DECIMAL(18,2)    NOT NULL DEFAULT 0.00 COMMENT '总充电费用（元）',
                                                avg_hours      DECIMAL(10,2)    DEFAULT NULL          COMMENT '平均充电时长（小时），按订单数加权；无订单为 NULL',
                                                kwh_per_order  DECIMAL(10,2)    DEFAULT NULL          COMMENT '单均电量（kWh/单）；无订单为 NULL',
                                                fee_per_order  DECIMAL(10,2)    DEFAULT NULL          COMMENT '单均费用（元/单）；无订单为 NULL',
                                                PRIMARY KEY (stat_date, week_flag, start_hour),
                                                KEY idx_week_hour (week_flag, start_hour),
                                                CONSTRAINT chk_time_pattern_hour CHECK (start_hour BETWEEN 0 AND 23),
                                                CONSTRAINT chk_time_pattern_week CHECK (week_flag IN ('工作日', '周末'))
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
    COMMENT = '充电订单时间规律分析 ADS 表（按日 × 星期类型 × 小时）';

-- 2. 查询与对账示例（可选）
-- 查看按日明细
SELECT * FROM ads_time_pattern ORDER BY stat_date, start_hour LIMIT 20;

-- 按日期类型和开始小时聚合；如需固定 48 行，应在查询层对缺失小时补零，
-- 不在本表中预存补零行。
SELECT week_flag,
       start_hour,
       SUM(order_cnt) AS order_cnt,
       ROUND(SUM(total_kwh), 2) AS total_kwh,
       ROUND(SUM(total_fee), 2) AS total_fee,
       ROUND(SUM(avg_hours * order_cnt) / NULLIF(SUM(order_cnt), 0), 2) AS avg_hours
FROM ads_time_pattern
GROUP BY week_flag, start_hour
ORDER BY week_flag, start_hour;

-- 全表对账（合计应与其他时间口径的 DWS 结果一致）
SELECT COUNT(*) AS row_cnt,
       SUM(order_cnt) AS total_order_cnt,
       ROUND(SUM(total_kwh), 2) AS total_kwh,
       ROUND(SUM(total_fee), 2) AS total_fee
FROM ads_time_pattern;

-- 业务方向：电池实时监测分析（方向 5）
-- 数据来源：chargerdb.dws_charge_session_stats + chargerdb.dws_realtime_device_hour
-- 目标数据库：charger_ads
-- 目标表：ads_battery_monitor
-- 数据粒度：session_id × stat_date × stat_hour（会话 × 日期 × 小时）
-- 设计说明：
--   1. 会话级指标来自 dws_charge_session_stats，小时级指标来自 dws_realtime_device_hour；
--   2. 异常标记 is_session_abnormal / is_hour_abnormal 使用压差、温差阈值判断；
--   3. 阈值默认 0.049V / 3.8℃（取当前样本 P99；0.05V/5℃ 下当前样本异常数为 0），
--      需与 pyspark/ads_battery_monitor.py 顶部常量保持一致；
--   4. 只使用现有两张 DWS 表中实际存在的字段，不重建 DWS。

USE charger_ads;

-- 1. 创建电池实时监测 ADS 表
--    说明：表存在则删除后重建。
DROP TABLE IF EXISTS ads_battery_monitor;

CREATE TABLE IF NOT EXISTS ads_battery_monitor (
                                                    session_id                BIGINT        NOT NULL COMMENT '充电会话ID（原始 esd）',
                                                    stat_date                 VARCHAR(10)   NOT NULL COMMENT '采样日期（yyyy-MM-dd）',
                                                    stat_hour                 INT           NOT NULL COMMENT '采样小时（0-23）',

                                                    -- 小时表 dws_realtime_device_hour 指标
                                                    hour_record_cnt           BIGINT        COMMENT '该会话该小时采样条数',
                                                    hour_avg_soc              DECIMAL(6,2)  COMMENT '小时平均SOC',
                                                    hour_max_voltage_diff     DECIMAL(10,3) COMMENT '小时最大单体压差(V)',
                                                    hour_max_temp_diff        DECIMAL(10,2) COMMENT '小时最大温差(℃)',
                                                    hour_avg_current          DECIMAL(10,2) COMMENT '小时平均充放电电流(A，负值表示放电)',

                                                    -- 会话表 dws_charge_session_stats 指标
                                                    session_record_cnt        BIGINT        COMMENT '会话采样总条数',
                                                    session_soc_avg           DECIMAL(6,2)  COMMENT '会话平均SOC',
                                                    session_soc_min           DECIMAL(6,2)  COMMENT '会话最低SOC',
                                                    session_soc_max           DECIMAL(6,2)  COMMENT '会话最高SOC',
                                                    session_max_voltage_diff  DECIMAL(10,3) COMMENT '会话最大单体压差(V)',
                                                    session_max_temp_diff     DECIMAL(10,2) COMMENT '会话最大温差(℃)',
                                                    session_temp_max          DECIMAL(6,2)  COMMENT '会话最高温度(℃)',
                                                    session_temp_min          DECIMAL(6,2)  COMMENT '会话最低温度(℃)',
                                                    first_time                VARCHAR(19)   COMMENT '会话最早采样时间',
                                                    last_time                 VARCHAR(19)   COMMENT '会话最晚采样时间',
                                                    duration_min              DECIMAL(10,2) COMMENT '会话持续时长(分钟)',

                                                    -- 异常标记（1=异常，0=正常）
                                                    is_session_abnormal       TINYINT       NOT NULL DEFAULT 0 COMMENT '该会话是否异常（压差或温差超阈值）',
                                                    session_abnormal_reason   VARCHAR(50)   DEFAULT NULL COMMENT '会话异常原因：压差偏高/温差偏高',
                                                    is_hour_abnormal          TINYINT       NOT NULL DEFAULT 0 COMMENT '该会话该小时是否异常（压差或温差超阈值）',
                                                    hour_abnormal_reason      VARCHAR(50)   DEFAULT NULL COMMENT '小时异常原因：压差偏高/温差偏高',

                                                    PRIMARY KEY (session_id, stat_date, stat_hour),
                                                    KEY idx_battery_hour (stat_date, stat_hour),
                                                    KEY idx_battery_session_abnormal (is_session_abnormal),
                                                    KEY idx_battery_hour_abnormal (is_hour_abnormal)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
    COMMENT = '电池实时监测ADS表（会话×日期×小时粒度；异常阈值：压差>0.049V或温差>3.8℃）';

-- 2. 查询与对账示例（可选）
SELECT * FROM ads_battery_monitor
ORDER BY stat_date, stat_hour, session_id
LIMIT 20;

SELECT session_id, stat_date, stat_hour,
       session_max_voltage_diff, session_max_temp_diff,
       is_session_abnormal, session_abnormal_reason,
       hour_max_voltage_diff, hour_max_temp_diff,
       is_hour_abnormal, hour_abnormal_reason
FROM ads_battery_monitor
WHERE is_session_abnormal = 1 OR is_hour_abnormal = 1
ORDER BY stat_date, stat_hour, session_id
LIMIT 20;


-- ADS 层建表脚本（MySQL） 方向6：站点资源分布分析
-- 数据库：charger_ads
-- 上游 Hive DWS：chargerdb.dws_station_facility_stats
-- ADS 表：ads_station_resource（区域 × 设施类型 粒度）
-- 运行方式：DataGrip 连接 MySQL（master:3306）后整段执行
-- 说明：ADS 字段沿用 DWS 已有口径，不另起字段名

USE charger_ads;

-- ads_station_resource：行政区 × 设施类型 粒度的站点资源分布
-- 可视化：各区域站点数、设备数、设施类型（交流/直流/交直流一体/其他）分布
DROP TABLE IF EXISTS ads_station_resource;

CREATE TABLE IF NOT EXISTS ads_station_resource (
                                                    district      VARCHAR(50)  COMMENT '所属行政区（由地址提取，失败记为未知）',
                                                    facility_type INT          COMMENT '设施类型 1交流 2直流 3交直流一体 4其他',
                                                    station_cnt   BIGINT       COMMENT '该区该类型充电站数量',
                                                    device_total  BIGINT       COMMENT '该区该类型设备总数',
                                                    max_device    INT          COMMENT '该区该类型单站最多设备台数',
                                                    location_cnt  BIGINT       COMMENT '该区该类型覆盖地点数（locationId 去重）',
                                                    PRIMARY KEY (district, facility_type)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = '站点资源分布ADS表（区域×设施类型粒度）';


-- 校验：建表完成后查看
SELECT * FROM ads_station_resource ORDER BY district, facility_type;
