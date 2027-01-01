# 数据说明

本目录记录 ChargeInsight 使用的课程实验数据及其字段口径。**完整原始 CSV 不随本仓库公开分发**；请向课程获取原始数据，并在获得许可、完成必要的匿名化之前，不要将完整数据提交到公开仓库。

## 数据来源

项目使用三类课程实验数据：

| 文件 | 内容 | 数据行数 | 列数 |
| --- | --- | ---: | ---: |
| `dsv13r2.csv` | 电池实时监测原始采样 | 40,599 | 11 |
| `nvv2t.csv` | 充电订单 | 3,395 | 22 |
| `nvv2t_md_end.csv` | 站点基础信息 | 105 | 8 |

来源说明：

- 三张表最初来自课程实验资料；
- 课程原始 `dsv13r2.csv` 只有一千五百多行，本项目的 `dsv13r2.csv` 在原版基础上扩充到了四万多行；
- `nvv2t.csv` 和 `nvv2t_md_end.csv` 沿用课程提供的表；
- 数据仅用于课程实训和数据分析展示，不能当作真实生产环境数据。

> 行数为按原始 CSV 统计的数据行数（不含表头）；三个文件均可按 UTF-8（带 BOM）读取。原始字段中的异常值、重复记录和业务规则过滤由 `sql/dwd.sql` 和后续 DWS 逻辑处理。

## 1. `dsv13r2.csv`：电池实时监测采样

一行是一条充电会话在某时刻的电池采样记录。主要字段：

| 字段 | 含义 |
| --- | --- |
| `esd` | 设备/会话监测标识，与订单表的 `sessionId` 对应 |
| `record_time` | 采样时间 |
| `soc` | 剩余电量百分比（SOC） |
| `pack_voltage` | 电池包电压 |
| `charge_current` | 充放电电流，保留正负号；按项目口径负值表示放电 |
| `max_cell_voltage` | 当前采样时刻单体最高电压 |
| `min_cell_voltage` | 当前采样时刻单体最低电压 |
| `max_temperature` | 当前采样时刻最高温度 |
| `min_temperature` | 当前采样时刻最低温度 |
| `available_energy` | 可用能量 |
| `available_capacity` | 可用容量 |

在数仓中的用途：

- DWD 合规采样进入 `dwd_charger_realtime`；
- DWS 按会话生成 `dws_charge_session_stats`，按“会话 × 小时”生成 `dws_realtime_device_hour`；
- ADS `ads_battery_monitor` 将小时级和会话级指标合并，供电池实时监测分析页面使用。

## 2. `nvv2t.csv`：充电订单

一行是一条订单记录，既包含订单本身，也包含用户、平台和站点维度。主要字段：

| 字段 | 含义 |
| --- | --- |
| `sessionId` | 充电会话/订单标识，与电池监测的 `esd` 对应 |
| `kwhTotal` | 订单充电量（kWh） |
| `charging_fees` | 充电费用 |
| `created` / `ended` | 订单创建、结束时间 |
| `startTime` / `endTime` | 开始、结束小时 |
| `chargeTimeHrs` | 充电时长（小时） |
| `weekday` | 星期 |
| `platform` | 用户下单平台（Android / iOS / Web） |
| `userId` | 用户标识 |
| `stationId` | 站点标识 |
| `locationId` | 位置区域标识 |
| `managerVehicle` | 管理车辆标识字段 |
| `facilityType` | 设施类型编码 |
| `Mon` ～ `Sun` | 一周各天的标记字段 |

在数仓中的用途：订单经过 ODS/DWD 清洗后进入站点运营、用户行为、设施效益、时间规律等多个主题的 DWS 和 ADS 指标计算。

## 3. `nvv2t_md_end.csv`：站点基础信息

一行是一个站点的信息。主要字段：

| 字段 | 含义 |
| --- | --- |
| `stationId` | 站点标识 |
| `locationId` | 位置区域标识 |
| `facilityType` | 设施类型编码 |
| `station_name` | 站点名称 |
| `address` | 站点地址 |
| `device_count` | 站点设备数量 |
| `open_time` | 开放时间 |
| `update_time` | 更新时间 |

该表与订单表通过站点/位置标识关联，并为地图和站点资源分布页面提供站点维度信息。

## 数据表关系

```text
dsv13r2.csv（电池采样）
    esd  ───────────────┐
                        │ sessionId
nvv2t.csv（订单） ──────┴── stationId / locationId ──→ nvv2t_md_end.csv（站点信息）
```

- 电池监测与订单通过 `esd = sessionId` 建立会话关联；
- 订单的 `stationId`、`locationId` 与站点表建立站点关联；
- 会话级和小时级指标都先基于会话标识聚合，再通过 PySpark ADS 写入 `charger_ads.ads_battery_monitor`。

## Hive ODS 对应关系

`sql/ods.sql` 从 HDFS 的 `/charger/` 目录加载文件：

| HDFS 文件 | Hive ODS 表 |
| --- | --- |
| `/charger/nvv2t.csv` | `chargerdb.ods_charger_order` |
| `/charger/dsv13r2.csv` | `chargerdb.ods_charger_realtime` |
| `/charger/nvv2t_md_end.csv` | `chargerdb.ods_charger_station` |

## 匿名样例目录

`data/sample/` 当前包含三张表的脱敏样例（`dsv13r2.csv`、`nvv2t.csv`、`nvv2t_md_end.csv`），每张表 15 行，仅用于展示字段格式和表间关联方式，不代表完整业务数据。

当前样例的处理方式：

- 15 个会话、15 个用户、15 个站点和 10 个位置区域标识分别映射为新的整数；
- 电池表的 `esd` 与订单表的 `sessionId` 使用同一套会话映射，订单与站点表的站点/位置标识保持可关联；
- 站点名称和地址已替换为“示例站点 / 示例地址”，不保留原始名称和地址；
- 其他指标字段保持原始值，便于理解字段含义和数据格式。

如需生成或使用匿名样例，应保证：

- `userId`、`esd`、`sessionId`、`stationId`、`locationId` 等标识字段被一致替换，不能据此还原原始用户或会话；
- 站点名称、地址等可识别信息按需替换为通用标签；
- 保留字段名、数据类型和表间对应关系，便于理解数据结构；
- 不把完整原始数据、真实用户标识或未经许可的课程资料放入仓库。

## 数据使用限制

- 本数据为课程实验数据，其中电池监测表为在课程原版基础上的扩充版本；
- 必须与原始授权和课程要求保持一致，不要将其表述为真实生产数据；
- 只有在课程/老师允许并且完成脱敏的前提下，才能公开数据文件；
- 仓库中的页面、截图和结论仅用于课程实训、作品展示和数据分析方法说明。
