--汽车充电桩数据分析
--创建数据库chargerdb
CREATE DATABASE if not exists chargerdb;
--使用数据库chargerdb
USE chargerdb;
-- 创建订单数据表
--创建表charger_order
CREATE TABLE if not exists ods_charger_order
(
sessionId int comment '充电会话ID（可关联过程数据）',
kwhTotal string comment '总充电量',
charging_fees string comment '充电费用',
created string comment '订单创建时间（完整时间戳）',
ended string comment '订单结束时间（完整时间戳）',
startTime int comment '开始时间（小时）',
endTime int comment '结束时间（小时）',
chargeTimeHrs string comment '充电时长(小时)',
weekday string comment '星期',
platform string comment '用户使用平台（android/ios)',
userId int comment '用户ID',
stationId int comment '充电站ID',
locationId int comment '位置ID',
managerVehicle string comment '是否管理车辆',
facilityType string comment '设施类型编码（1 交流、2 直流、3 交直流一体）',
Mon int comment '周一',
Tues int comment '周二',
Wed int comment '周三',
Thurs int comment '周四',
Fri int comment '周五',
Sat int comment '周六',
Sun int comment '周日'
)
row format delimited
fields terminated by ','
stored as textfile
tblproperties("skip.header.line.count"="1");
--加载原始数据集
LOAD DATA INPATH '/charger/nvv2t.csv' INTO TABLE ods_charger_order;
--查看数据
SELECT * FROM ods_charger_order LIMIT 10;


-- 使用数据库 chargerdb
USE chargerdb;

-- 创建实时充电数据表
CREATE TABLE if not exists ods_charger_realtime
(
esd int comment '充电会话ID（可关联过程数据）',
record_time string comment '数据记录时间戳（科学计数法）',
soc string comment '剩余电量百分比(SOC)',
pack_voltage string comment '电池组总电压(V)',
charge_current string comment '充电电流(A)（负值表示放电）',
max_cell_voltage string comment '单体最高电压(V)',
min_cell_voltage string comment '单体最低电压(V)',
max_temperature int comment '电池组最高温度(℃)',
min_temperature int comment '电池组最低温度(℃)',
available_energy string comment '电池可用能量(kw)',
available_capacity string comment '电池可用容量(Ah)'
)
row format delimited
fields terminated by ','
stored as textfile
tblproperties("skip.header.line.count"="1");

-- 加载实时充电原始数据集（请将路径替换为HDFS实际存放路径）
LOAD DATA INPATH '/charger/dsv13r2.csv' INTO TABLE ods_charger_realtime;

-- 查看数据
SELECT * FROM ods_charger_realtime LIMIT 10;

-- 使用数据库 chargerdb
USE chargerdb;

-- 创建充电站点信息表
CREATE TABLE if not exists ods_charger_station
(
stationId int comment '充电站ID',
locationId int comment '位置ID',
facilityType int comment '设施类型编码（1 交流、2 直流、3 交直流一体）',
station_name string comment '充电站名称',
address string comment '详细地址',
device_count int comment '该充电站数量',
open_time string comment '运营时间（时间段）',
update_time string comment '元数据更新时间'
)
row format delimited
fields terminated by ','
stored as textfile
tblproperties("skip.header.line.count"="1");

-- 加载站点原始数据集（请将路径替换为HDFS实际存放路径）
LOAD DATA INPATH '/charger/nvv2t_md_end.csv' INTO TABLE ods_charger_station;

-- 查看数据
SELECT * FROM ods_charger_station LIMIT 10;