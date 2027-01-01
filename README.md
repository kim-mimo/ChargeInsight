# ChargeInsight 充电桩运营数据分析平台

面向充电桩运营场景的端到端数据分析与可视化项目：原始 CSV → HDFS/Hive 数仓分层 → PySpark 计算 ADS 指标 → MySQL → Flask + ECharts 前端。

> 课程实训项目 · 基于历史采样数据 · 非生产系统

![电池实时监测分析](docs/screenshots/battery-monitor.jpg)

## 项目简介

ChargeInsight 将充电桩订单、设备实时监测和站点信息三类数据整合到数据仓库中，按 ODS、DWD、DWS、ADS 四层完成清洗、聚合和指标计算，再通过 Flask 接口和 ECharts 图表提供六个分析页面：

- 站点运营分析
- 用户行为分析
- 设施类型效益分析
- 时间规律分析
- 电池实时监测分析
- 站点资源分布分析

本项目是团队课程实训项目，数据来自课程实验数据（其中电池实时监测数据在课程原版基础上做过扩充，详见 [data/README.md](data/README.md)）。项目用于展示数据分析流程和可视化实现，不代表真实生产系统。

**个人重点：电池实时监测分析。** 该模块以“会话 × 小时”为粒度识别电池压差、温差和过温异常，并通过热力图、趋势图、原因分布和明细表定位异常时段与异常会话。

## 项目亮点

- **完整的数据闭环**：数据接入、数仓分层、PySpark 指标计算、MySQL 落地、Flask API、ECharts 展示全部打通。
- **六个业务主题**：覆盖站点、用户、设施、时间、电池和资源分布六类运营分析。
- **可解释的统计规则**：电池异常基于当前样本 P99 阈值和明确的指标口径，不是黑盒预测模型。
- **交互式分析**：筛选、排序、图表点击联动、明细查看和数据下钻均在页面中完成。
- **工程化意识**：数据库连接和地图密钥通过环境变量配置，原始数据不随仓库公开分发。

## 系统架构

```mermaid
flowchart LR
    CSV["原始 CSV 数据"] --> HDFS["HDFS /charger"]
    HDFS --> ODS["Hive ODS 原始层"]
    ODS --> DWD["Hive DWD 明细层"]
    DWD --> DWS["Hive DWS 会话级 / 小时级汇总层"]
    DWS --> SPARK["PySpark ADS 指标计算"]
    SPARK --> MYSQL["MySQL charger_ads 应用库"]
    MYSQL --> FLASK["Flask + PyMySQL 后端"]
    FLASK --> API["JSON API"]
    API --> WEB["ECharts 前端页面"]
    AMAP["高德地图 JS API"] -. 站点地图 .-> WEB
```

数据流说明：

| 层次 | 作用 | 本项目的实现 |
| --- | --- | --- |
| ODS | 接入原始 CSV，保留原始字段 | `ods_charger_order`、`ods_charger_realtime`、`ods_charger_station` |
| DWD | 类型转换、去重、业务规则过滤 | `dwd.sql`，输出 Parquet 明细表 |
| DWS | 按业务主题聚合 | `dws.sql`，生成站点、用户、设施、时间、会话和小时级汇总表 |
| ADS | 面向页面的最终指标 | `ads.sql` 建 MySQL 表，`pyspark/` 计算并写入 |
| 服务层 | 查询 MySQL 并返回 JSON | `web/app.py`、`web/db.py` |
| 展示层 | 图表、筛选和交互 | `web/templates/`、`web/static/`、ECharts、高德地图 |

更详细的表级数据流、页面模块映射和架构说明见 [docs/architecture.md](docs/architecture.md)。

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 存储与计算 | Hadoop HDFS、Hive、Spark / PySpark |
| 应用数据库 | MySQL（`charger_ads`） |
| 后端 | Python、Flask、PyMySQL |
| 前端 | HTML、CSS、JavaScript、ECharts |
| 地图 | 高德地图 JS API（GCJ-02 坐标） |
| 开发与大数据工具 | DataGrip、spark-submit、Hive SQL |

## 页面与功能

| 页面 | 路由 | 主要内容 |
| --- | --- | --- |
| 站点运营分析 | `/station-operation` | 站点运营 KPI、郑州站点分布地图、地址运营排行、区域对比和站点排行 |
| 用户行为分析 | `/user-behavior` | 用户 × 平台视角、平台偏好、频次与消费、用户明细 |
| 设施类型效益分析 | `/facility-benefit` | 交流电、直流电、交直流一体等设施类型的订单/电量/费用结构、单均表现和效益明细 |
| 时间规律分析 | `/time-pattern` | 按日期、星期类型和小时观察订单时间分布、24 小时热力图、趋势与时段 |
| 电池实时监测分析 | `/battery-monitor` | 会话 × 小时的电池监测 KPI、24 小时工况热力图、日度趋势、异常原因分布、会话明细 |
| 站点资源分布分析 | `/station-resource` | 行政区和设施类型两个维度下的站点、设备、地址资源分布与结构差异 |

### 页面截图

![电池实时监测分析](docs/screenshots/battery-monitor.jpg)

<details>
<summary>查看其他五个分析页面截图</summary>

| 站点运营分析 | 用户行为分析 |
| :---: | :---: |
| ![站点运营分析](docs/screenshots/station-operation.jpg) | ![用户行为分析](docs/screenshots/user-behavior.jpg) |

| 设施类型效益分析 | 时间规律分析 |
| :---: | :---: |
| ![设施类型效益分析](docs/screenshots/facility-benefit.jpg) | ![时间规律分析](docs/screenshots/time-pattern.jpg) |

![站点资源分布分析](docs/screenshots/station-resource.jpg)

</details>

## 电池实时监测分析（重点模块）

### 数据口径

- 电池页以 **会话 × 小时** 为粒度，一条小时记录对应某个会话在某个日期、某个小时内的采样汇总。
- 页面展示的是 ADS 预计算后的历史采样数据，不是秒级实时流。
- 异常标记和异常原因由 PySpark ADS 脚本预计算，前端读取 `is_session_abnormal`、`is_hour_abnormal` 等字段，不重新计算阈值。

### 判定规则

阈值来自当前样本的 P99 统计，仅用于本项目分析演示，**不是设备安全标准**：

| 判定对象 | 规则 |
| --- | --- |
| 压差偏高 | 最大单体电压差 > 0.049 V |
| 温差偏高 | 最大温度差 > 3.8 ℃ |
| 过温 | 会话最高温度 > 39.3 ℃（会话级） |

- 会话异常：压差偏高、温差偏高或过温，满足任意一项即标记为异常；
- 小时异常：该小时最大压差超过阈值，或该小时最大温差超过阈值；
- 小时表没有绝对最高温度字段，过温只做会话级判定，不下沉到小时记录；
- 异常原因由多个命中条件组合而成，例如“压差偏高”“温差偏高”“压差偏高、温差偏高”。

### 页面组成

- **KPI 卡片**：监测会话数、异常会话数、异常会话率、异常小时记录数、平均 SOC、最高监测温度；
- **24 小时工况热力图**：行表示周一至周日，列表示 0–23 时，可切换异常小时数、平均温差、平均压差；点击格子筛选下方明细；
- **日度趋势图**：按日期查看异常小时数、平均 SOC、平均温差和平均压差；
- **异常原因分布**：统计当前范围内异常会话的主异常原因，点击条形可联动筛选；
- **会话监测明细**：一行一个会话，查看会话概要、电池指标和小时工况明细。

### 读图注意

- 会话数和小时记录数是不同粒度，不能相加或混算；
- 异常是统计意义上的偏高预警，**不等同于设备故障或安全事故**；
- 小时级异常只覆盖压差和温差，不包含绝对温度过温；
- 该页面不包含站点、设施类型等字段，也不与站点地图联动。

完整代码见 [pyspark/ads_battery_monitor.py](pyspark/ads_battery_monitor.py) 与 [web/static/js/battery_monitor.js](web/static/js/battery_monitor.js)。

## 项目结构

```text
ChargeInsight/
├── README.md
├── requirements.txt
├── .gitignore
├── .env.example
├── web/
│   ├── app.py                         # Flask 入口与页面/JSON 接口
│   ├── db.py                          # MySQL 连接与查询封装
│   ├── templates/                     # 页面模板
│   ├── static/
│   │   ├── css/                       # 页面样式
│   │   ├── js/                        # ECharts 图表与交互逻辑
│   │   └── data/station_coords.json   # 站点地址与 GCJ-02 坐标映射
├── pyspark/
│   ├── ads_battery_monitor.py
│   ├── ads_facility_benefit.py
│   ├── ads_station_operation.py
│   ├── ads_station_resource.py
│   ├── ads_time_pattern.py
│   └── ads_user_behavior.py
├── sql/
│   ├── ods.sql                        # Hive ODS 建表与数据加载
│   ├── dwd.sql                        # Hive DWD 清洗
│   ├── dws.sql                        # Hive DWS 聚合
│   └── ads.sql                        # MySQL ADS 建表
├── data/
│   ├── README.md                      # 数据来源、口径和字段说明
│   └── sample/                        # 每张表 15 行的脱敏样例
└── docs/
    ├── architecture.md                # 架构与数据流详解
    └── screenshots/                   # 页面截图
```

## 快速开始

### 1. 前置条件

- Python 3.11（或与 Flask 兼容的 Python 3.x 环境）
- 可访问的 MySQL 实例，且 `charger_ads` 库中已有 ADS 数据
- 如需运行站点地图页面：配置高德地图 JS API 的两个环境变量并保持网络可用
- 如需重跑大数据流程：还需要 Hadoop HDFS、Hive、Spark 3.3 环境（详见下文“大数据流程”）

### 2. 安装 Web 依赖

在仓库根目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 3. 配置环境变量

`.env.example` 列出了项目使用的变量名，**它只是模板，不会被 Flask 自动读取**。请在运行 Flask 前通过终端、PowerShell 或 IDE 运行配置设置环境变量；`.env` 不应提交到 Git。

Web 后端至少需要：

```powershell
$env:CHARGER_MYSQL_HOST="127.0.0.1"
$env:CHARGER_MYSQL_PORT="3306"
$env:CHARGER_MYSQL_USER="your_mysql_user"
$env:CHARGER_MYSQL_PASSWORD="your_mysql_password"
$env:CHARGER_MYSQL_DATABASE="charger_ads"
```

地图页面可选设置：

```powershell
$env:AMAP_JS_KEY="your_amap_js_key"
$env:AMAP_JS_SECURITY_CODE="your_amap_security_code"
```

### 4. 启动

```powershell
cd web
python app.py
```

打开 <http://127.0.0.1:5000>，默认跳转到站点运营分析页面；电池实时监测页面地址为 <http://127.0.0.1:5000/battery-monitor>。

> 如果 MySQL 暂时不可用，或 `charger_ads` 中的 ADS 表没有数据，页面会显示数据加载失败提示；此时不是前端图表代码问题，请先检查数据库连接和 ADS 表数据。

## 大数据流程（可选）

如果需要从原始 CSV 重新生成 MySQL 中的 ADS 表，需要使用虚拟机上的 Hadoop、Hive 和 Spark 环境。

1. 将原始数据上传到 HDFS 的 `/charger/` 目录：

   ```text
   /charger/nvv2t.csv
   /charger/dsv13r2.csv
   /charger/nvv2t_md_end.csv
   ```

2. 按顺序在 Hive 中执行：

   ```text
   sql/ods.sql   →   sql/dwd.sql   →   sql/dws.sql
   ```

3. 在 MySQL 中执行 `sql/ads.sql`，创建 `charger_ads` 库和 ADS 表。

4. 配置数据库连接、Hive Metastore、Spark JDBC 驱动等参数后，依次提交 `pyspark/` 下的 ADS 脚本，例如：

   ```bash
   spark-submit \
     --master 'local[*]' \
     --jars /path/to/mysql-connector-j-8.3.0.jar \
     pyspark/ads_battery_monitor.py
   ```

   不同脚本的依赖略有差异，请以各脚本顶部的运行说明为准。

5. ADS 表写入完成后，再启动 Flask 页面查看结果。

> 发布环境中请通过环境变量提供数据库密码和地图密钥，不要把真实密码写入 SQL、Python 或前端源码。

## 数据说明

本仓库不包含完整原始 CSV 数据；数据字段、行数、来源和脱敏约定见 [data/README.md](data/README.md)。

- `data/sample/`：三张表的脱敏样例，每张 15 行；用户、会话、站点和位置标识已一致替换，站点名称和地址已泛化，仅用于展示字段格式，不代表完整业务数据；
- `dsv13r2.csv`：电池实时监测原始采样数据，约 4 万行，用于 DWS/ADS 会话和小时指标计算；
- `nvv2t.csv`：充电订单数据，包含用户、平台、时间和站点信息；
- `nvv2t_md_end.csv`：站点基础信息，包含站点名称、地址、设备和设施类型等字段。

原始数据来自课程实验资料，其中 `dsv13r2.csv` 在课程原版基础上做过扩充，其余两张表沿用课程提供的表。请勿将课程数据描述为真实生产数据，也不要在未获许可的情况下公开完整原始数据或用户标识。

## 已知限制

- 这是课程实训与作品展示项目，不是生产级系统；
- 页面展示的是历史采样数据，不是实时设备遥测流；
- 电池异常阈值由当前样本 P99 得出，只用于统计分析演示，不能替代设备安全标准或检修判断；
- 当前没有故障标签、预测模型或告警推送能力；“异常”不等于“故障”或“安全事故”；
- 完整运行 Web 页面需要提前准备好 MySQL 中的 ADS 数据；仅启动 Flask 不会有数据；
- 大数据流程依赖 Hadoop/Hive/Spark 虚拟机环境，不能只靠 `pip install -r requirements.txt` 完成；
- 站点地图依赖高德地图服务和有效的 JS API 配置；坐标来源于高德地理编码，使用时应遵守高德地图服务条款。

## 许可与声明

本仓库目前未附加开源许可证，仅用于课程实训和个人作品展示。第三方组件（如 ECharts、高德地图）及课程实验数据归各自权利人所有；如需将项目或数据用于商业用途，请先确认课程、团队和第三方平台的授权要求。
