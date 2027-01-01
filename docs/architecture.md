# 系统架构与数据流

本文档说明 ChargeInsight 的整体数据链路、各层职责和电池实时监测模块的完整数据流。它是 [README](../README.md) 架构部分的展开，便于读者快速理解项目结构和数据口径。

## 1. 整体架构

```mermaid
flowchart LR
    ORDER["订单 CSV<br/>nvv2t.csv"] --> HDFS["HDFS /charger"]
    REALTIME["电池监测 CSV<br/>dsv13r2.csv"] --> HDFS
    STATION["站点信息 CSV<br/>nvv2t_md_end.csv"] --> HDFS
    HDFS --> ODS["Hive ODS 原始层"]
    ODS --> DWD["Hive DWD 明细层"]
    DWD --> DWS["Hive DWS 汇总层"]
    DWS --> PYSPARK["PySpark ADS 计算脚本"]
    PYSPARK --> MYSQL["MySQL charger_ads"]
    MYSQL --> FLASK["Flask + PyMySQL 后端"]
    FLASK --> API["JSON API"]
    API --> FRONTEND["HTML / JavaScript / ECharts 前端"]
    AMAP["高德地图 JS API"] -. 地图服务 .-> FRONTEND
```

这条链路分成三段：

1. **离线数仓段**：原始 CSV 上传到 HDFS，由 Hive SQL 完成 ODS、DWD、DWS 三层建模；
2. **应用指标段**：PySpark 读取 DWS 汇总结果，计算 ADS 指标并写入 MySQL；
3. **在线展示段**：Flask 查询 MySQL 的 ADS 表，向前端返回 JSON，浏览器用 ECharts 绘图和处理交互。

页面展示的不是原始 CSV 直接查询结果，而是已经计算好的 ADS 应用层数据。

## 2. 各层职责

| 层次 | 引擎 | 主要职责 | 对应文件/表 |
| --- | --- | --- | --- |
| 数据源 | 文件 | 提供订单、电池监测和站点基础数据 | `nvv2t.csv`、`dsv13r2.csv`、`nvv2t_md_end.csv` |
| ODS | Hive | 接收原始数据，保留原始字段 | `chargerdb.ods_charger_order`、`ods_charger_realtime`、`ods_charger_station`；见 `sql/ods.sql` |
| DWD | Hive | 清洗、类型规范、异常过滤、去重，形成可用明细 | `sql/dwd.sql` 中的 `dwd_charging_order`、`dwd_charger_realtime`、`dwd_charger_station` |
| DWS | Hive | 按站点、用户、设施、时间、会话和小时进行汇总 | `sql/dws.sql` 中的多张 DWS 表 |
| ADS | PySpark + MySQL | 生成最终页面指标，写入应用数据库 | `pyspark/ads_*.py`、`charger_ads.ads_*` |
| 服务层 | Flask + PyMySQL | 将 MySQL 记录包装成页面 JSON | `web/app.py`、`web/db.py` |
| 展示层 | HTML/CSS/JS + ECharts | 展示图表、筛选、明细和交互 | `web/templates/`、`web/static/` |

### ODS、DWD、DWS、ADS 的区别

- **ODS**：只负责“把原始数据接进来”，不做过多业务加工；
- **DWD**：把原始记录清洗成可靠、统一的明细数据，例如过滤非法记录和重复记录；
- **DWS**：根据业务主题做汇总，例如按会话、按小时、按站点或按用户聚合；
- **ADS**：面向具体页面的最终数据，字段和粒度直接服务前端展示。

四层分开的好处是：原始数据可追溯，清洗规则集中，汇总口径可复用，前端不需要每次扫描原始明细数据。

## 3. 数据源与 ODS 对应关系

`sql/ods.sql` 使用 Hive `LOAD DATA INPATH` 从 HDFS 的 `/charger/` 加载数据：

| HDFS 路径 | Hive ODS 表 | 内容 |
| --- | --- | --- |
| `/charger/nvv2t.csv` | `chargerdb.ods_charger_order` | 充电订单及用户、平台、站点字段 |
| `/charger/dsv13r2.csv` | `chargerdb.ods_charger_realtime` | 电池实时监测采样记录 |
| `/charger/nvv2t_md_end.csv` | `chargerdb.ods_charger_station` | 站点基础信息 |

字段和来源说明见 [data/README.md](../data/README.md)。

## 4. 端到端数据流

### 4.1 数据接入

1. 将三个原始 CSV 上传到 HDFS 的 `/charger/` 目录；
2. 执行 `sql/ods.sql`，建立 `chargerdb` 数据库和三张 ODS 表；
3. ODS 表中的每行记录基本对应原始文件的一条记录。

### 4.2 清洗（DWD）

执行 `sql/dwd.sql`，对订单、电池采样和站点数据做清洗：

- 订单数据整理字段类型并过滤不满足业务规则的记录；
- 电池采样数据检查标识、时间、SOC、电压、电流、温度、能量/容量等字段范围，并处理重复采样；
- 站点数据整理站点名称、地址、设备数量和设施类型等字段；
- 清洗后的明细数据以 Parquet 形式存放在 Hive 数仓中，供 DWS 使用。

### 4.3 汇总（DWS）

执行 `sql/dws.sql`，按业务主题汇总：

- 站点运营：站点/日期维度的订单、电量、费用等；
- 用户行为：用户 × 平台维度的订单频次、消费和活跃天数；
- 设施类型效益：不同设施类型的订单、电量、费用结构和单均表现；
- 时间规律：按日期、星期类型和开始小时的订单分布；
- 电池监测：会话级统计和“会话 × 日期 × 小时”统计；
- 站点资源：行政区 × 设施类型的站点、设备和地址分布。

### 4.4 应用指标（ADS）

执行 `sql/ads.sql` 在 MySQL 的 `charger_ads` 数据库中建表，然后运行 `pyspark/` 下的六个 ADS 脚本，将结果写入 MySQL：

| PySpark 脚本 | 写入的 MySQL 表 | 对应页面 |
| --- | --- | --- |
| `ads_station_operation.py` | `ads_station_operation` | 站点运营分析 |
| `ads_user_behavior.py` | `ads_user_behavior` | 用户行为分析 |
| `ads_facility_benefit.py` | `ads_facility_benefit` | 设施类型效益分析 |
| `ads_time_pattern.py` | `ads_time_pattern` | 时间规律分析 |
| `ads_battery_monitor.py` | `ads_battery_monitor` | 电池实时监测分析 |
| `ads_station_resource.py` | `ads_station_resource` | 站点资源分布分析 |

### 4.5 查询与展示

1. Flask 启动时读取环境变量，加载数据库和地图配置；
2. 浏览器请求页面路由，渲染模板；
3. 前端 JavaScript 请求对应的 JSON 接口；
4. Flask 通过 PyMySQL 查询 MySQL 的 ADS 表，并返回 JSON；
5. ECharts 负责绘制图表，浏览器端完成筛选、排序和图表联动。

## 5. 电池实时监测模块的数据流

```mermaid
flowchart LR
    RAW["dsv13r2.csv"] --> ODS["chargerdb.ods_charger_realtime"]
    ORDER["nvv2t.csv"] --> ODSO["chargerdb.ods_charger_order"]
    ODS --> DWD["chargerdb.dwd_charger_realtime"]
    ODSO --> DWDO["chargerdb.dwd_charging_order"]
    DWD --> SESSION["dws_charge_session_stats<br/>会话级"]
    DWD --> HOUR["dws_realtime_device_hour<br/>会话 × 小时"]
    DWDO -. 会话/站点上下文 .-> SESSION
    DWDO -. 会话/站点上下文 .-> HOUR
    SESSION --> ADS["charger_ads.ads_battery_monitor"]
    HOUR --> ADS
    ADS --> API["/api/battery-monitor/overview"]
    API --> PAGE["/battery-monitor"]
```

### 5.1 两级粒度

- **会话级**：汇总一个完整会话的采样次数、平均/最低/最高 SOC、最大压差、最大温差、最高/最低温度、开始/结束时间和持续时长；
- **小时级**：按会话、日期和小时汇总采样次数、平均 SOC、最大压差、最大温差和平均电流；
- ADS 表以“会话 × 日期 × 小时”为记录粒度，保留时序空位，并将会话级指标重复关联到对应小时行，便于前端同时做小时分析和会话分析。

### 5.2 电池指标定义

- **SOC**：电池剩余电量百分比；
- **压差**：同一个采样时刻 `max_cell_voltage - min_cell_voltage`；
- **温差**：同一个采样时刻 `max_temperature - min_temperature`；
- **过温**：会话最高温度超过设定阈值；
- **异常**：按项目设定阈值识别出的偏高记录，是统计预警信号。

### 5.3 本项目阈值和判定

阈值按当前样本分布的 P99 设定，可通过环境变量覆盖：

| 判定 | 规则 | 级别 |
| --- | --- | --- |
| 压差偏高 | 最大压差 > 0.049 V | 会话级、小时级 |
| 温差偏高 | 最大温差 > 3.8 ℃ | 会话级、小时级 |
| 过温 | 最高温度 > 39.3 ℃ | 仅会话级 |

- 会话级异常：压差、温差、过温任意一个命中；
- 小时级异常：该小时的压差或温差命中；
- 小时表没有绝对最高温度字段，因此不会把会话级的“过温”复制到所有小时记录；
- 前端直接使用 ADS 的 `is_session_abnormal`、`is_hour_abnormal` 及原因字段，不在浏览器重新计算阈值。

> 这些阈值仅用于当前课程样本的分析演示，不是设备安全标准；异常不等同于故障或安全事故。

### 5.4 页面展示

- **KPI 卡片**：监测会话数、异常会话数、异常会话率、异常小时记录数、平均 SOC、最高监测温度；
- **24 小时工况热力图**：星期 × 小时，展示异常小时数、平均温差或平均压差；
- **日度趋势图**：按日期看异常小时数、平均 SOC、平均温差、平均压差；
- **异常原因分布**：查看异常会话的主异常原因及占比；
- **会话明细表与抽屉**：查看会话概况、电池指标和小时工况。

## 6. 关键技术取舍

| 选择 | 原因 |
| --- | --- |
| Hive 做 ODS/DWD/DWS，PySpark 写 ADS | 原始数据和汇总适合离线批处理，PySpark 便于把结果写入 MySQL |
| MySQL 存 ADS 指标，不直接存原始日志 | 应用查询轻量，Flask 页面只读取计算结果 |
| ADS 预计算异常标记 | 前端逻辑简单，统计口径统一；图表打开不需要全量扫描电池采样 |
| 前端使用 ECharts | 适合折线图、热力图、条形图、饼图等交互式业务图表 |
| 使用 P99 阈值 | 对当前样本的偏高记录给出可解释的统计口径；同时明确不是安全标准 |
| 不把网页称为“实时流” | 页面数据来自历史采样汇总，避免概念误用 |

## 7. 架构层面的限制

- 当前项目是课程实训项目，不包含完整的生产级监控、权限体系和高可用部署；
- 当前离线数据处理以课程虚拟机环境为主，没有做集群性能压测；
- ADS 表是批处理结果，不会自动处理实时到达的电池采样；
- 页面异常是统计阈值下的分析结果，需要结合设备手册和现场检修才能判断真实故障。
