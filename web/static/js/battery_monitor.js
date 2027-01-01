(() => {
    "use strict";

    const API_URL = "/api/battery-monitor/overview";
    const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    const HOUR_LABELS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
    const REASON_ORDER = ["温差偏高", "压差偏高", "压差偏高、温差偏高", "过温"];
    const REASON_LABELS = new Map([
        ["温差偏高", "温差偏高"],
        ["压差偏高", "压差偏高"],
        ["压差偏高、温差偏高", "压差与温差同时偏高"],
        ["过温", "过温"],
    ]);
    const STATUS_FILTER_LABELS = {
        "": "全部会话",
        abnormal: "仅异常会话",
        normal: "仅正常会话",
    };
    const HEATMAP_METRICS = {
        abnormal: { label: "异常小时记录数", shortLabel: "异常小时数", unit: "条" },
        temp: { label: "平均温差", shortLabel: "平均温差", unit: "℃" },
        voltage: { label: "平均压差", shortLabel: "平均压差", unit: "V" },
    };
    const TREND_METRICS = {
        abnormal: {
            label: "异常小时记录数",
            subtitle: "按有采样的日期聚合异常小时记录数；点击某一天数据点定位下方该日期的会话。",
            unit: "条",
        },
        soc: {
            label: "平均 SOC",
            subtitle: "按有采样的日期聚合平均 SOC（小时记录等权）；点击某一天数据点定位下方该日期的会话。",
            unit: "%",
        },
        temp: {
            label: "平均最大温差",
            subtitle: "按有采样的日期聚合平均小时最大温差（小时记录等权）；点击某一天数据点定位下方该日期的会话。",
            unit: "℃",
        },
        voltage: {
            label: "平均最大压差",
            subtitle: "按有采样的日期聚合平均小时最大压差（小时记录等权）；点击某一天数据点定位下方该日期的会话。",
            unit: "V",
        },
    };

    const state = {
        rows: [],
        sessionsById: new Map(),
        sessionList: [],
        loaded: false,
        minDate: "",
        maxDate: "",
        startDate: "",
        endDate: "",
        status: "",
        reason: "",
        heatmapMetric: "abnormal",
        trendMetric: "abnormal",
        detailFilter: null,
        search: "",
        tableSort: "abnormal_first",
        pageSize: 20,
        page: 1,
        drawerSessionId: null,
    };

    let heatmapChart = null;
    let trendChart = null;
    let reasonChart = null;
    let currentHeatmapMeta = [];
    let currentTrend = [];
    let currentReasons = [];
    let lastDrawerTrigger = null;
    let resizeFrame = 0;

    const intFmt = new Intl.NumberFormat("zh-CN");
    const decimalFmts = new Map();
    const $ = (id) => document.getElementById(id);

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
        }[character]));
    }

    function toFinite(value) {
        if (value === null || value === undefined || value === "") return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function toValue(value, fallback = 0) {
        const number = toFinite(value);
        return number === null ? fallback : number;
    }

    function formatCount(value) {
        const number = toFinite(value);
        return number === null ? "--" : intFmt.format(number);
    }

    function formatDecimal(value, digits = 2) {
        const number = toFinite(value);
        if (number === null) return "--";
        const safeDigits = Math.max(0, Math.min(4, Number(digits) || 0));
        if (!decimalFmts.has(safeDigits)) {
            decimalFmts.set(safeDigits, new Intl.NumberFormat("zh-CN", {
                minimumFractionDigits: safeDigits,
                maximumFractionDigits: safeDigits,
            }));
        }
        return decimalFmts.get(safeDigits).format(number);
    }

    function pad2(value) {
        return String(value).padStart(2, "0");
    }

    function formatHourRange(hour) {
        const number = Number(hour);
        if (!Number.isInteger(number) || number < 0 || number > 23) return "--";
        return `${pad2(number)}:00–${pad2(number + 1)}:00`;
    }

    function weekdayIndex(dateStr) {
        const parts = String(dateStr || "").split("-").map(Number);
        if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return -1;
        const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
        if (Number.isNaN(date.getTime())) return -1;
        return (date.getUTCDay() + 6) % 7;
    }

    function weekdayLabel(dateStr) {
        const index = weekdayIndex(dateStr);
        return index >= 0 ? WEEKDAY_LABELS[index] : "";
    }

    function reasonLabel(rawReason) {
        if (!rawReason) return "未注明原因";
        return REASON_LABELS.get(rawReason) || rawReason;
    }

    function isAbnormalFlag(value) {
        return Number(value) === 1;
    }

    function meanOf(rows, field) {
        let sum = 0;
        let count = 0;
        rows.forEach((row) => {
            const value = toFinite(row[field]);
            if (value === null) return;
            sum += value;
            count += 1;
        });
        return count > 0 ? sum / count : null;
    }

    function buildSessions(rows) {
        const sessionsById = new Map();
        const sessionList = [];
        rows.forEach((row) => {
            const id = String(row.session_id);
            let session = sessionsById.get(id);
            if (!session) {
                session = {
                    id,
                    sessionId: row.session_id,
                    rows: [],
                    firstTime: row.first_time || "",
                    lastTime: row.last_time || "",
                    durationMin: toFinite(row.duration_min),
                    recordCount: toFinite(row.session_record_cnt),
                    socAvg: toFinite(row.session_soc_avg),
                    socMin: toFinite(row.session_soc_min),
                    socMax: toFinite(row.session_soc_max),
                    maxVoltageDiff: toFinite(row.session_max_voltage_diff),
                    maxTempDiff: toFinite(row.session_max_temp_diff),
                    tempMax: toFinite(row.session_temp_max),
                    tempMin: toFinite(row.session_temp_min),
                    isAbnormal: isAbnormalFlag(row.is_session_abnormal),
                    reason: row.session_abnormal_reason || "",
                };
                sessionsById.set(id, session);
                sessionList.push(session);
            }
            session.rows.push(row);
        });
        sessionList.forEach((session) => {
            session.rows.sort((left, right) => (
                String(left.stat_date).localeCompare(String(right.stat_date))
                || Number(left.stat_hour) - Number(right.stat_hour)
            ));
        });
        return { sessionsById, sessionList };
    }

    function getMainFilteredRows() {
        const start = state.startDate;
        const end = state.endDate;
        const filtered = [];
        state.rows.forEach((row) => {
            const date = String(row.stat_date || "");
            if (start && date < start) return;
            if (end && date > end) return;
            const session = state.sessionsById.get(String(row.session_id));
            if (!session) return;
            if (state.status === "abnormal" && !session.isAbnormal) return;
            if (state.status === "normal" && session.isAbnormal) return;
            if (state.reason && session.reason !== state.reason) return;
            filtered.push(row);
        });
        return filtered;
    }

    function getSessionIds(rows) {
        const ids = new Set();
        rows.forEach((row) => ids.add(String(row.session_id)));
        return ids;
    }

    function getSessionsByIds(ids) {
        const sessions = [];
        ids.forEach((id) => {
            const session = state.sessionsById.get(id);
            if (session) sessions.push(session);
        });
        return sessions;
    }

    function computeKpis(rows, sessions) {
        let abnormalSessions = 0;
        sessions.forEach((session) => {
            if (session.isAbnormal) abnormalSessions += 1;
        });
        let abnormalHours = 0;
        let socSum = 0;
        let socCount = 0;
        let maxTemp = null;
        rows.forEach((row) => {
            if (isAbnormalFlag(row.is_hour_abnormal)) abnormalHours += 1;
            const soc = toFinite(row.hour_avg_soc);
            if (soc !== null) {
                socSum += soc;
                socCount += 1;
            }
        });
        sessions.forEach((session) => {
            const temperature = toFinite(session.tempMax);
            if (temperature !== null && (maxTemp === null || temperature > maxTemp)) {
                maxTemp = temperature;
            }
        });
        return {
            sessionCount: sessions.length,
            abnormalSessions,
            abnormalRate: sessions.length > 0 ? (abnormalSessions / sessions.length) * 100 : null,
            abnormalHours,
            avgSoc: socCount > 0 ? socSum / socCount : null,
            maxTemp,
        };
    }

    function describeScope() {
        const start = state.startDate;
        const end = state.endDate;
        const dateLabel = start && end
            ? (start === end ? start : `${start} 至 ${end}`)
            : "未选择";
        const statusLabel = STATUS_FILTER_LABELS[state.status] || "全部会话";
        let text = `${dateLabel} · ${statusLabel}`;
        if (state.reason) text += ` · 异常原因：${reasonLabel(state.reason)}`;
        return text;
    }

    function renderScope(rows, sessions) {
        setText("battery-scope-range", `当前范围：${describeScope()}`);
        setText(
            "battery-scope-scale",
            `规模参考：${formatCount(sessions.length)} 个会话 · ${formatCount(rows.length)} 条小时记录（历史采样）`,
        );
    }

    function renderKpis(kpis) {
        setText("kpi-battery-sessions", formatCount(kpis.sessionCount));
        setText("kpi-battery-abnormal-sessions", formatCount(kpis.abnormalSessions));
        setText("kpi-battery-abnormal-rate", formatDecimal(kpis.abnormalRate, 2));
        setText("kpi-battery-abnormal-hours", formatCount(kpis.abnormalHours));
        setText("kpi-battery-avg-soc", formatDecimal(kpis.avgSoc, 2));
        setText("kpi-battery-max-temp", formatDecimal(kpis.maxTemp, 2));
    }

    function syncControls() {
        const hasData = state.loaded && state.rows.length > 0;
        ["battery-start-date", "battery-end-date"].forEach((id) => {
            const input = $(id);
            if (!input) return;
            input.disabled = !hasData;
            if (state.minDate) input.min = state.minDate;
            else input.removeAttribute("min");
            if (state.maxDate) input.max = state.maxDate;
            else input.removeAttribute("max");
            input.value = id === "battery-start-date" ? (state.startDate || "") : (state.endDate || "");
        });
        document.querySelectorAll("#battery-status-filter button[data-status]").forEach((button) => {
            const active = (button.dataset.status || "") === state.status;
            button.disabled = !hasData;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
        const reasonSelect = $("battery-reason-filter");
        if (reasonSelect) {
            reasonSelect.disabled = !hasData || state.status === "normal";
            reasonSelect.value = state.status === "normal" ? "" : state.reason;
        }
        const resetButton = $("battery-reset");
        if (resetButton) resetButton.disabled = !hasData;

        document.querySelectorAll("#battery-heatmap-metric button[data-heatmap-metric]").forEach((button) => {
            const active = button.dataset.heatmapMetric === state.heatmapMetric;
            button.disabled = !hasData;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
        document.querySelectorAll("#battery-trend-metric button[data-trend-metric]").forEach((button) => {
            const active = button.dataset.trendMetric === state.trendMetric;
            button.disabled = !hasData;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });

        const searchInput = $("battery-session-search");
        if (searchInput) {
            searchInput.disabled = !hasData;
            searchInput.value = state.search;
        }
        const sortSelect = $("battery-sort");
        if (sortSelect) {
            sortSelect.disabled = !hasData;
            sortSelect.value = state.tableSort;
        }
        const pageSizeSelect = $("battery-page-size");
        if (pageSizeSelect) {
            pageSizeSelect.disabled = !hasData;
            pageSizeSelect.value = String(state.pageSize);
        }
    }

    function showChartMessage(chart, message) {
        if (!chart) return;
        chart.clear();
        chart.setOption({
            animation: false,
            title: {
                text: message,
                left: "center",
                top: "middle",
                textStyle: { color: "#52657c", fontSize: 13, fontWeight: "normal" },
            },
        });
    }

    function heatmapCellValue(cell) {
        if (!cell || cell.samples === 0) return null;
        if (state.heatmapMetric === "abnormal") return cell.abnormal;
        if (state.heatmapMetric === "temp") {
            return cell.tempCount > 0 ? cell.tempSum / cell.tempCount : null;
        }
        if (state.heatmapMetric === "voltage") {
            return cell.voltageCount > 0 ? cell.voltageSum / cell.voltageCount : null;
        }
        return null;
    }

    function heatmapTooltip(params) {
        if (!params || !Array.isArray(params.value)) return "";
        const hour = Number(params.value[0]);
        const weekday = Number(params.value[1]);
        if (!Number.isInteger(hour) || !Number.isInteger(weekday)) return "";
        const cell = currentHeatmapMeta[weekday]?.[hour];
        const title = `${WEEKDAY_LABELS[weekday] || ""} ${formatHourRange(hour)}`;
        if (!cell || cell.samples === 0) {
            return `<strong>${escapeHtml(title)}</strong><br/>无采样小时记录`;
        }
        const lines = [
            `<strong>${escapeHtml(title)}</strong>`,
            `异常小时记录：${formatCount(cell.abnormal)} 条`,
            `平均温差：${formatDecimal(cell.tempCount > 0 ? cell.tempSum / cell.tempCount : null, 2)} ℃`,
            `平均压差：${formatDecimal(cell.voltageCount > 0 ? cell.voltageSum / cell.voltageCount : null, 3)} V`,
            `样本小时记录：${formatCount(cell.samples)} 条`,
        ];
        return lines.join("<br/>");
    }

    function renderHeatmap(rows) {
        if (!heatmapChart) return;
        currentHeatmapMeta = Array.from({ length: 7 }, () => (
            Array.from({ length: 24 }, () => ({
                samples: 0,
                abnormal: 0,
                tempSum: 0,
                tempCount: 0,
                voltageSum: 0,
                voltageCount: 0,
            }))
        ));
        rows.forEach((row) => {
            const weekday = weekdayIndex(row.stat_date);
            const hour = Number(row.stat_hour);
            if (weekday < 0 || !Number.isInteger(hour) || hour < 0 || hour > 23) return;
            const cell = currentHeatmapMeta[weekday][hour];
            cell.samples += 1;
            if (isAbnormalFlag(row.is_hour_abnormal)) cell.abnormal += 1;
            const temp = toFinite(row.hour_max_temp_diff);
            if (temp !== null) {
                cell.tempSum += temp;
                cell.tempCount += 1;
            }
            const voltage = toFinite(row.hour_max_voltage_diff);
            if (voltage !== null) {
                cell.voltageSum += voltage;
                cell.voltageCount += 1;
            }
        });

        const data = [];
        let maxValue = 0;
        let hasValue = false;
        for (let weekday = 0; weekday < 7; weekday += 1) {
            for (let hour = 0; hour < 24; hour += 1) {
                const cell = currentHeatmapMeta[weekday][hour];
                const value = heatmapCellValue(cell);
                if (value === null) {
                    data.push([hour, weekday, "-"]);
                    continue;
                }
                hasValue = true;
                if (value > maxValue) maxValue = value;
                data.push([hour, weekday, Number(value.toFixed(3))]);
            }
        }

        if (!hasValue) {
            showChartMessage(heatmapChart, "当前筛选下暂无小时工况数据");
            return;
        }

        const metric = HEATMAP_METRICS[state.heatmapMetric] || HEATMAP_METRICS.abnormal;
        heatmapChart.setOption({
            animation: false,
            textStyle: {
                fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", Arial, sans-serif',
            },
            tooltip: {
                trigger: "item",
                backgroundColor: "#ffffff",
                borderColor: "#dce5ef",
                borderWidth: 1,
                textStyle: { color: "#1f2937", fontSize: 12, lineHeight: 20 },
                extraCssText: "box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);",
                formatter: heatmapTooltip,
            },
            grid: { left: 48, right: 24, top: 16, bottom: 86 },
            xAxis: {
                type: "category",
                data: HOUR_LABELS,
                splitArea: { show: false },
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#cbd5e1" } },
                axisLabel: { color: "#52657c", fontSize: 11, interval: 0 },
            },
            yAxis: {
                type: "category",
                data: WEEKDAY_LABELS,
                inverse: true,
                splitArea: { show: false },
                axisTick: { show: false },
                axisLine: { show: false },
                axisLabel: { color: "#334e68", fontSize: 12, margin: 10 },
            },
            visualMap: {
                min: 0,
                max: maxValue > 0 ? maxValue : 1,
                dimension: 2,
                calculable: false,
                orient: "horizontal",
                left: "center",
                bottom: 14,
                // 横向 visualMap 的 itemHeight 控制色带长度、itemWidth 控制色带厚度。
                itemWidth: 10,
                itemHeight: 160,
                text: ["高", "低"],
                textGap: 8,
                textStyle: { color: "#52657c", fontSize: 11 },
                inRange: { color: ["#eff6ff", "#93c5fd", "#2563eb", "#1e3a8a"] },
            },
            series: [{
                name: metric.label,
                type: "heatmap",
                data,
                itemStyle: { borderColor: "#ffffff", borderWidth: 1.5, borderRadius: 2 },
                emphasis: { itemStyle: { borderColor: "#0f172a", borderWidth: 1.5 } },
            }],
        }, true);
    }

    function renderTrend(rows) {
        if (!trendChart) return;
        const byDate = new Map();
        rows.forEach((row) => {
            const date = String(row.stat_date || "");
            if (!date) return;
            let day = byDate.get(date);
            if (!day) {
                day = {
                    date,
                    samples: 0,
                    abnormal: 0,
                    socSum: 0,
                    socCount: 0,
                    tempSum: 0,
                    tempCount: 0,
                    voltageSum: 0,
                    voltageCount: 0,
                };
                byDate.set(date, day);
            }
            day.samples += 1;
            if (isAbnormalFlag(row.is_hour_abnormal)) day.abnormal += 1;
            const soc = toFinite(row.hour_avg_soc);
            if (soc !== null) {
                day.socSum += soc;
                day.socCount += 1;
            }
            const temp = toFinite(row.hour_max_temp_diff);
            if (temp !== null) {
                day.tempSum += temp;
                day.tempCount += 1;
            }
            const voltage = toFinite(row.hour_max_voltage_diff);
            if (voltage !== null) {
                day.voltageSum += voltage;
                day.voltageCount += 1;
            }
        });

        const dates = Array.from(byDate.keys()).sort();
        currentTrend = dates.map((date) => {
            const day = byDate.get(date);
            const avgSoc = day.socCount > 0 ? day.socSum / day.socCount : null;
            const avgTemp = day.tempCount > 0 ? day.tempSum / day.tempCount : null;
            const avgVoltage = day.voltageCount > 0 ? day.voltageSum / day.voltageCount : null;
            let value = null;
            if (state.trendMetric === "abnormal") value = day.abnormal;
            else if (state.trendMetric === "soc") value = avgSoc;
            else if (state.trendMetric === "temp") value = avgTemp;
            else if (state.trendMetric === "voltage") value = avgVoltage;
            return {
                date,
                value,
                samples: day.samples,
                abnormal: day.abnormal,
                avgSoc,
                avgTemp,
                avgVoltage,
            };
        });

        const metric = TREND_METRICS[state.trendMetric] || TREND_METRICS.abnormal;
        setText("battery-trend-subtitle", metric.subtitle);
        if (!currentTrend.length) {
            showChartMessage(trendChart, "当前筛选下暂无日度采样数据");
            return;
        }

        const precision = state.trendMetric === "voltage" ? 3 : 2;
        const formatTick = (value) => (
            state.trendMetric === "abnormal"
                ? formatCount(value)
                : formatDecimal(value, precision)
        );
        const symbolSize = currentTrend.length > 120 ? 3 : 5;
        trendChart.setOption({
            animation: false,
            textStyle: {
                fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", Arial, sans-serif',
            },
            tooltip: {
                trigger: "axis",
                axisPointer: { type: "line", lineStyle: { color: "#94a3b8", width: 1 } },
                backgroundColor: "#ffffff",
                borderColor: "#dce5ef",
                borderWidth: 1,
                textStyle: { color: "#1f2937", fontSize: 12, lineHeight: 20 },
                extraCssText: "box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);",
                formatter: (params) => {
                    const first = Array.isArray(params) ? params[0] : null;
                    if (!first) return "";
                    const point = currentTrend[first.dataIndex];
                    if (!point) return "";
                    return [
                        `<strong>${escapeHtml(point.date)}</strong>`,
                        `异常小时记录：${formatCount(point.abnormal)} 条`,
                        `平均 SOC：${formatDecimal(point.avgSoc, 2)} %`,
                        `平均温差：${formatDecimal(point.avgTemp, 2)} ℃`,
                        `平均压差：${formatDecimal(point.avgVoltage, 3)} V`,
                        `样本小时记录：${formatCount(point.samples)} 条`,
                    ].join("<br/>");
                },
            },
            grid: { left: 54, right: 22, top: 34, bottom: 34 },
            xAxis: {
                type: "category",
                boundaryGap: false,
                data: dates,
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#cbd5e1" } },
                axisLabel: {
                    color: "#52657c",
                    fontSize: 11,
                    hideOverlap: true,
                    formatter: (value) => String(value).slice(5),
                },
            },
            yAxis: {
                type: "value",
                min: 0,
                name: metric.unit,
                nameTextStyle: { color: "#64748b", fontSize: 11, padding: [0, 0, 0, 0] },
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: "#52657c", fontSize: 11, formatter: formatTick },
                splitLine: { lineStyle: { color: "#e9eff5" } },
                minInterval: state.trendMetric === "abnormal" ? 1 : 0,
            },
            series: [{
                name: metric.label,
                type: "line",
                data: currentTrend.map((point) => point.value),
                smooth: false,
                symbol: "circle",
                symbolSize,
                showSymbol: true,
                connectNulls: false,
                lineStyle: { color: "#2563eb", width: 2 },
                itemStyle: { color: "#2563eb", borderColor: "#ffffff", borderWidth: 1 },
                emphasis: { focus: "series", itemStyle: { borderColor: "#1e3a8a", borderWidth: 2 } },
                areaStyle: {
                    color: {
                        type: "linear",
                        x: 0,
                        y: 0,
                        x2: 0,
                        y2: 1,
                        colorStops: [
                            { offset: 0, color: "rgba(37, 99, 235, 0.18)" },
                            { offset: 1, color: "rgba(37, 99, 235, 0.02)" },
                        ],
                    },
                },
            }],
        }, true);
    }

    function renderReason(sessions) {
        if (!reasonChart) return;
        const counts = new Map();
        let totalAbnormal = 0;
        sessions.forEach((session) => {
            if (!session.isAbnormal) return;
            totalAbnormal += 1;
            const raw = session.reason || "未注明原因";
            counts.set(raw, (counts.get(raw) || 0) + 1);
        });
        const entries = Array.from(counts.entries())
            .filter(([, count]) => count > 0)
            .sort((left, right) => {
                const countDiff = right[1] - left[1];
                if (countDiff !== 0) return countDiff;
                const leftOrder = REASON_ORDER.indexOf(left[0]);
                const rightOrder = REASON_ORDER.indexOf(right[0]);
                return (leftOrder < 0 ? 999 : leftOrder) - (rightOrder < 0 ? 999 : rightOrder);
            });
        currentReasons = entries.map(([raw, count]) => ({
            raw,
            label: reasonLabel(raw),
            count,
            percent: totalAbnormal > 0 ? (count / totalAbnormal) * 100 : null,
        }));

        if (!currentReasons.length) {
            showChartMessage(reasonChart, "当前筛选下暂无异常会话");
            return;
        }

        reasonChart.setOption({
            animation: false,
            textStyle: {
                fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", Arial, sans-serif',
            },
            tooltip: {
                trigger: "item",
                backgroundColor: "#ffffff",
                borderColor: "#dce5ef",
                borderWidth: 1,
                textStyle: { color: "#1f2937", fontSize: 12, lineHeight: 20 },
                extraCssText: "box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);",
                formatter: (params) => {
                    const item = currentReasons[params.dataIndex];
                    if (!item) return "";
                    return [
                        `<strong>${escapeHtml(item.label)}</strong>`,
                        `异常会话：${formatCount(item.count)} 个`,
                        `占异常会话：${formatDecimal(item.percent, 2)} %`,
                    ].join("<br/>");
                },
            },
            grid: { left: 146, right: 48, top: 16, bottom: 28 },
            xAxis: {
                type: "value",
                min: 0,
                minInterval: 1,
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: "#52657c", fontSize: 11 },
                splitLine: { lineStyle: { color: "#e9eff5" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: currentReasons.map((item) => item.label),
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: "#334e68", fontSize: 12, width: 132, overflow: "break" },
            },
            series: [{
                name: "异常会话数",
                type: "bar",
                data: currentReasons.map((item) => ({ value: item.count, rawReason: item.raw })),
                barMaxWidth: 22,
                itemStyle: { color: "#2563eb", borderRadius: [0, 4, 4, 0] },
                emphasis: { itemStyle: { color: "#1d4ed8" } },
                label: {
                    show: true,
                    position: "right",
                    color: "#334e68",
                    fontSize: 11,
                    formatter: (params) => formatCount(params.value),
                },
            }],
        }, true);
    }

    function getTableSessions(rows) {
        const baseIds = getSessionIds(rows);
        let ids = baseIds;
        if (state.detailFilter) {
            const matched = new Set();
            rows.forEach((row) => {
                const id = String(row.session_id);
                if (!baseIds.has(id)) return;
                if (state.detailFilter.type === "cell") {
                    if (
                        weekdayIndex(row.stat_date) === state.detailFilter.weekday
                        && Number(row.stat_hour) === state.detailFilter.hour
                    ) {
                        matched.add(id);
                    }
                } else if (state.detailFilter.type === "day" && row.stat_date === state.detailFilter.date) {
                    matched.add(id);
                }
            });
            ids = matched;
        }
        if (state.search) {
            const term = state.search.toLowerCase();
            ids = new Set(Array.from(ids).filter((id) => id.toLowerCase().includes(term)));
        }
        return getSessionsByIds(ids);
    }

    function compareStartDesc(left, right) {
        return String(right.firstTime).localeCompare(String(left.firstTime))
            || Number(right.sessionId) - Number(left.sessionId);
    }

    function sortSessions(sessions) {
        const list = [...sessions];
        const compareTemp = (left, right) => (right.maxTempDiff ?? -Infinity) - (left.maxTempDiff ?? -Infinity);
        const compareVoltage = (left, right) => (right.maxVoltageDiff ?? -Infinity) - (left.maxVoltageDiff ?? -Infinity);
        if (state.tableSort === "temp_desc") {
            return list.sort((left, right) => compareTemp(left, right) || compareVoltage(left, right) || compareStartDesc(left, right));
        }
        if (state.tableSort === "voltage_desc") {
            return list.sort((left, right) => compareVoltage(left, right) || compareTemp(left, right) || compareStartDesc(left, right));
        }
        if (state.tableSort === "temp_max_desc") {
            return list.sort((left, right) => (
                (right.tempMax ?? -Infinity) - (left.tempMax ?? -Infinity)
                || compareTemp(left, right)
                || compareStartDesc(left, right)
            ));
        }
        if (state.tableSort === "start_desc") return list.sort(compareStartDesc);
        return list.sort((left, right) => (
            Number(right.isAbnormal) - Number(left.isAbnormal)
            || compareTemp(left, right)
            || compareVoltage(left, right)
            || compareStartDesc(left, right)
        ));
    }

    function describeDetailFilter() {
        if (!state.detailFilter) return "";
        if (state.detailFilter.type === "cell") {
            return `${WEEKDAY_LABELS[state.detailFilter.weekday] || ""} · ${formatHourRange(state.detailFilter.hour)}`;
        }
        if (state.detailFilter.type === "day") {
            return `${state.detailFilter.date}（${weekdayLabel(state.detailFilter.date)}）`;
        }
        return "";
    }

    function renderActiveFilter() {
        const box = $("battery-active-filter");
        if (!box) return;
        if (!state.detailFilter) {
            box.hidden = true;
            setText("battery-active-filter-label", "");
            return;
        }
        box.hidden = false;
        setText("battery-active-filter-label", describeDetailFilter());
    }

    function renderPagination(totalPages, page, total) {
        const prev = $("battery-prev-page");
        const next = $("battery-next-page");
        const pages = $("battery-pagination-pages");
        if (prev) prev.disabled = total === 0 || page <= 1;
        if (next) next.disabled = total === 0 || page >= totalPages;
        if (!pages) return;
        if (total === 0) {
            pages.innerHTML = "";
            return;
        }
        const numbers = [];
        const add = (number) => {
            if (number >= 1 && number <= totalPages && !numbers.includes(number)) numbers.push(number);
        };
        add(1);
        for (let number = page - 2; number <= page + 2; number += 1) add(number);
        add(totalPages);
        numbers.sort((left, right) => left - right);
        const parts = [];
        numbers.forEach((number, index) => {
            if (index > 0 && number - numbers[index - 1] > 1) {
                parts.push('<span class="battery-pagination-ellipsis" aria-hidden="true">…</span>');
            }
            const active = number === page;
            parts.push(
                `<button type="button" data-page="${number}" class="${active ? "is-active" : ""}" ${active ? 'aria-current="page"' : ""} aria-label="第 ${number} 页">${number}</button>`,
            );
        });
        pages.innerHTML = parts.join("");
    }

    function renderTable(rows) {
        const scopeSessionCount = getSessionIds(rows).size;
        const sorted = sortSessions(getTableSessions(rows));
        const total = sorted.length;
        const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
        state.page = total === 0 ? 1 : Math.min(Math.max(1, state.page), totalPages);
        const start = (state.page - 1) * state.pageSize;
        const pageSessions = sorted.slice(start, start + state.pageSize);
        const body = $("battery-table-body");

        if (body) {
            if (!pageSessions.length) {
                const message = state.detailFilter || state.search
                    ? "当前筛选下暂无可定位的会话；可清除明细定位、调整搜索词或修改主筛选条件后重试。"
                    : "当前筛选下暂无会话监测记录；可调整日期范围、会话状态或异常原因后重试。";
                body.innerHTML = `<tr><td colspan="10" class="table-status">${escapeHtml(message)}</td></tr>`;
            } else {
                body.innerHTML = pageSessions.map((session) => {
                    const abnormal = session.isAbnormal;
                    return `
                        <tr data-session-id="${escapeHtml(session.id)}">
                            <td class="battery-id-cell">${escapeHtml(session.id)}</td>
                            <td class="battery-time-cell">${escapeHtml(session.firstTime || "--")}</td>
                            <td>${formatDecimal(session.durationMin, 2)}</td>
                            <td>${formatDecimal(session.socAvg, 2)}</td>
                            <td>${formatDecimal(session.maxVoltageDiff, 3)}</td>
                            <td>${formatDecimal(session.maxTempDiff, 2)}</td>
                            <td>${formatDecimal(session.tempMax, 2)}</td>
                            <td><span class="battery-status-badge ${abnormal ? "is-abnormal" : "is-normal"}">${abnormal ? "异常" : "正常"}</span></td>
                            <td class="battery-reason-cell">${abnormal ? escapeHtml(reasonLabel(session.reason)) : '<span class="battery-muted">—</span>'}</td>
                            <td><button type="button" class="battery-view-btn" data-view-session="${escapeHtml(session.id)}" aria-haspopup="dialog" aria-label="查看会话 ${escapeHtml(session.id)} 详情">查看</button></td>
                        </tr>
                    `;
                }).join("");
            }
        }

        if (total === 0) {
            setText("battery-table-meta", "暂无符合条件的会话");
        } else {
            setText(
                "battery-table-meta",
                `第 ${formatCount(start + 1)}–${formatCount(Math.min(start + state.pageSize, total))} 条，共 ${formatCount(total)} 个会话`,
            );
        }
        const narrowed = Boolean(state.detailFilter || state.search);
        setText(
            "battery-result-count",
            narrowed
                ? `筛选后 ${formatCount(total)} 个会话 · 当前范围 ${formatCount(scopeSessionCount)} 个`
                : `共 ${formatCount(total)} 个会话`,
        );
        renderPagination(totalPages, state.page, total);
        renderActiveFilter();
    }

    function renderTableSection() {
        if (!state.loaded) return;
        renderTable(getMainFilteredRows());
    }

    function renderDrawer(session) {
        const statusText = session.isAbnormal
            ? `异常会话 · ${reasonLabel(session.reason)}`
            : "正常会话";
        setText("battery-drawer-title", `会话 ${session.id}`);
        setText(
            "battery-drawer-subtitle",
            `${statusText} · ${session.firstTime || "--"} 至 ${session.lastTime || "--"}`,
        );
        const body = $("battery-drawer-body");
        if (!body) return;
        const hourRows = session.rows;
        const abnormalHourCount = hourRows.filter((row) => isAbnormalFlag(row.is_hour_abnormal)).length;
        const hourTableRows = hourRows.map((row) => {
            const hourAbnormal = isAbnormalFlag(row.is_hour_abnormal);
            const reason = hourAbnormal ? reasonLabel(row.hour_abnormal_reason) : "";
            return `
                <tr class="${hourAbnormal ? "is-abnormal-hour" : ""}">
                    <td>${escapeHtml(row.stat_date)}</td>
                    <td>${formatHourRange(row.stat_hour)}</td>
                    <td>${formatCount(row.hour_record_cnt)}</td>
                    <td>${formatDecimal(row.hour_avg_soc, 2)}</td>
                    <td>${formatDecimal(row.hour_max_voltage_diff, 3)}</td>
                    <td>${formatDecimal(row.hour_max_temp_diff, 2)}</td>
                    <td>${formatDecimal(row.hour_avg_current, 2)}</td>
                    <td>
                        <span class="battery-status-badge ${hourAbnormal ? "is-abnormal" : "is-normal"}">${hourAbnormal ? "异常" : "正常"}</span>
                        ${hourAbnormal ? `<span class="battery-hour-reason">${escapeHtml(reason)}</span>` : ""}
                    </td>
                </tr>
            `;
        }).join("");

        body.innerHTML = `
            <section class="battery-drawer-section">
                <div class="battery-drawer-section-head">
                    <h3>会话概要</h3>
                    <span>ADS 会话级口径</span>
                </div>
                <div class="battery-detail-metrics">
                    <div class="battery-detail-metric is-datetime"><span>开始时间</span><strong>${escapeHtml(session.firstTime || "--")}</strong></div>
                    <div class="battery-detail-metric is-datetime"><span>结束时间</span><strong>${escapeHtml(session.lastTime || "--")}</strong></div>
                    <div class="battery-detail-metric"><span>持续时长</span><strong>${formatDecimal(session.durationMin, 2)}<small>分钟</small></strong></div>
                    <div class="battery-detail-metric"><span>采样记录数</span><strong>${formatCount(session.recordCount)}<small>条</small></strong></div>
                    <div class="battery-detail-metric"><span>监测小时数</span><strong>${formatCount(hourRows.length)}<small>小时</small></strong></div>
                </div>
            </section>
            <section class="battery-drawer-section">
                <div class="battery-drawer-section-head">
                    <h3>电池指标</h3>
                    <span>会话级</span>
                </div>
                <div class="battery-detail-metrics battery-detail-metrics--four">
                    <div class="battery-detail-metric"><span>平均 SOC</span><strong>${formatDecimal(session.socAvg, 2)}<small>%</small></strong></div>
                    <div class="battery-detail-metric"><span>最低 SOC</span><strong>${formatDecimal(session.socMin, 2)}<small>%</small></strong></div>
                    <div class="battery-detail-metric"><span>最高 SOC</span><strong>${formatDecimal(session.socMax, 2)}<small>%</small></strong></div>
                    <div class="battery-detail-metric"><span>最大压差</span><strong>${formatDecimal(session.maxVoltageDiff, 3)}<small>V</small></strong></div>
                    <div class="battery-detail-metric"><span>最大温差</span><strong>${formatDecimal(session.maxTempDiff, 2)}<small>℃</small></strong></div>
                    <div class="battery-detail-metric"><span>最高温度</span><strong>${formatDecimal(session.tempMax, 2)}<small>℃</small></strong></div>
                    <div class="battery-detail-metric"><span>最低温度</span><strong>${formatDecimal(session.tempMin, 2)}<small>℃</small></strong></div>
                </div>
            </section>
            <section class="battery-drawer-section">
                <div class="battery-drawer-section-head">
                    <h3>小时工况明细</h3>
                    <span>${formatCount(hourRows.length)} 条 · 小时异常 ${formatCount(abnormalHourCount)} 条</span>
                </div>
                <div class="battery-hour-wrap" tabindex="0" role="region" aria-label="会话 ${escapeHtml(session.id)} 小时工况明细表，可使用方向键或 PageDown 滚动">
                    <table class="battery-hour-table">
                        <caption class="visually-hidden">会话 ${escapeHtml(session.id)} 小时工况明细：日期、小时、采样条数、小时平均 SOC、小时最大压差、小时最大温差、小时平均电流、小时异常标记与原因。</caption>
                        <thead>
                            <tr>
                                <th scope="col">日期</th>
                                <th scope="col">小时</th>
                                <th scope="col">采样条数</th>
                                <th scope="col">平均 SOC(%)</th>
                                <th scope="col">最大压差(V)</th>
                                <th scope="col">最大温差(℃)</th>
                                <th scope="col">平均电流(A)</th>
                                <th scope="col">异常标记 / 原因</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${hourTableRows || '<tr><td colspan="8" class="table-status">该会话暂无小时工况记录。</td></tr>'}
                        </tbody>
                    </table>
                </div>
                <p class="panel-footnote battery-drawer-footnote">会话级指标沿用 ADS 完整会话汇总口径；小时明细列出该会话在 ADS 中的全部监测记录。小时级异常只按压差/温差判定；过温为会话级原因，不复制到小时记录；平均电流保留 ADS 原始正负值。“异常”不代表设备故障或安全事故。</p>
            </section>
        `;
    }

    function resolveFocusTrigger(trigger) {
        const candidate = trigger && typeof trigger.closest === "function" ? trigger.closest("button") : null;
        if (candidate) return candidate;
        const drawer = $("battery-drawer");
        if (document.activeElement instanceof HTMLElement && drawer && !drawer.contains(document.activeElement)) {
            return document.activeElement;
        }
        return null;
    }

    function openDrawer(sessionId, trigger) {
        const session = state.sessionsById.get(String(sessionId));
        if (!session) return;
        const page = document.querySelector(".battery-page");
        const drawer = $("battery-drawer");
        const backdrop = $("battery-drawer-backdrop");
        if (!drawer || !backdrop) return;
        lastDrawerTrigger = resolveFocusTrigger(trigger);
        state.drawerSessionId = session.id;
        renderDrawer(session);
        if (page) page.setAttribute("inert", "");
        drawer.hidden = false;
        backdrop.hidden = false;
        document.body.classList.add("drawer-open");
        const closeButton = $("battery-drawer-close");
        if (closeButton) closeButton.focus();
        else drawer.focus();
        announce(`已打开会话 ${session.id} 详情`);
    }

    function closeDrawer(restoreFocus = true) {
        const drawer = $("battery-drawer");
        const backdrop = $("battery-drawer-backdrop");
        const page = document.querySelector(".battery-page");
        if (!drawer || drawer.hidden) return;
        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
        if (page) page.removeAttribute("inert");
        document.body.classList.remove("drawer-open");
        state.drawerSessionId = null;
        const trigger = lastDrawerTrigger;
        lastDrawerTrigger = null;
        if (restoreFocus && trigger && document.contains(trigger)) trigger.focus();
    }

    function handleDrawerKeydown(event) {
        const drawer = $("battery-drawer");
        if (!drawer || drawer.hidden) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeDrawer(true);
            return;
        }
        if (event.key !== "Tab") return;
        const focusable = Array.from(
            drawer.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ).filter((element) => element.offsetParent !== null || element === document.activeElement);
        if (!focusable.length) {
            event.preventDefault();
            drawer.focus();
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    function announce(message) {
        setText("battery-live-status", message);
    }

    function scrollToRecords() {
        const target = $("battery-records-section");
        if (!target) return;
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }

    function setDetailFilter(filter, message) {
        state.detailFilter = filter;
        state.page = 1;
        renderTableSection();
        scrollToRecords();
        announce(message);
    }

    function handleDateChange(event) {
        if (!state.loaded) return;
        const startEl = $("battery-start-date");
        const endEl = $("battery-end-date");
        if (!startEl || !endEl) return;
        let start = startEl.value || state.minDate;
        let end = endEl.value || state.maxDate;
        if (start > end) {
            if (event && event.target === startEl) end = start;
            else start = end;
        }
        state.startDate = start;
        state.endDate = end;
        state.detailFilter = null;
        state.page = 1;
        renderAll();
        announce(`日期范围已更新为 ${start} 至 ${end}`);
    }

    function resetFilters() {
        state.startDate = state.minDate;
        state.endDate = state.maxDate;
        state.status = "";
        state.reason = "";
        state.heatmapMetric = "abnormal";
        state.trendMetric = "abnormal";
        state.detailFilter = null;
        state.search = "";
        state.tableSort = "abnormal_first";
        state.pageSize = 20;
        state.page = 1;
        renderAll();
        announce("已重置电池监测筛选");
    }

    function renderAll() {
        if (!state.loaded) return;
        const rows = getMainFilteredRows();
        const sessions = getSessionsByIds(getSessionIds(rows));
        const kpis = computeKpis(rows, sessions);
        syncControls();
        renderScope(rows, sessions);
        renderKpis(kpis);
        renderHeatmap(rows);
        renderTrend(rows);
        renderReason(sessions);
        renderTable(rows);
    }

    function bindEvents() {
        $("battery-start-date")?.addEventListener("change", handleDateChange);
        $("battery-end-date")?.addEventListener("change", handleDateChange);
        $("battery-status-filter")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-status]");
            if (!button || !state.loaded) return;
            state.status = button.dataset.status || "";
            if (state.status !== "abnormal") state.reason = "";
            state.detailFilter = null;
            state.page = 1;
            renderAll();
            announce(`会话状态已切换为${STATUS_FILTER_LABELS[state.status] || "全部会话"}`);
        });
        $("battery-reason-filter")?.addEventListener("change", (event) => {
            if (!state.loaded) return;
            state.reason = event.target.value || "";
            if (state.reason) state.status = "abnormal";
            state.detailFilter = null;
            state.page = 1;
            renderAll();
            announce(state.reason ? `异常原因已筛选为${reasonLabel(state.reason)}` : "异常原因已恢复为全部原因");
        });
        $("battery-reset")?.addEventListener("click", () => {
            if (state.loaded) resetFilters();
        });
        $("battery-heatmap-metric")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-heatmap-metric]");
            if (!button || !state.loaded) return;
            const metricKey = button.dataset.heatmapMetric;
            if (!HEATMAP_METRICS[metricKey]) return;
            state.heatmapMetric = metricKey;
            renderAll();
            announce(`热力图指标已切换为${HEATMAP_METRICS[metricKey].label}`);
        });
        $("battery-trend-metric")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-trend-metric]");
            if (!button || !state.loaded) return;
            const metricKey = button.dataset.trendMetric;
            if (!TREND_METRICS[metricKey]) return;
            state.trendMetric = metricKey;
            renderAll();
            announce(`日度趋势指标已切换为${TREND_METRICS[metricKey].label}`);
        });
        $("battery-session-search")?.addEventListener("input", (event) => {
            if (!state.loaded) return;
            state.search = event.target.value.trim();
            state.page = 1;
            renderTableSection();
        });
        $("battery-sort")?.addEventListener("change", (event) => {
            if (!state.loaded) return;
            state.tableSort = event.target.value;
            state.page = 1;
            renderTableSection();
        });
        $("battery-page-size")?.addEventListener("change", (event) => {
            if (!state.loaded) return;
            state.pageSize = Number(event.target.value) || 20;
            state.page = 1;
            renderTableSection();
        });
        $("battery-prev-page")?.addEventListener("click", () => {
            if (state.page <= 1) return;
            state.page -= 1;
            renderTableSection();
        });
        $("battery-next-page")?.addEventListener("click", () => {
            state.page += 1;
            renderTableSection();
        });
        $("battery-pagination-pages")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-page]");
            if (!button) return;
            state.page = Number(button.dataset.page) || 1;
            renderTableSection();
        });
        $("battery-clear-detail-filter")?.addEventListener("click", () => {
            if (!state.detailFilter) return;
            state.detailFilter = null;
            state.page = 1;
            renderTableSection();
            announce("已清除明细定位");
        });
        $("battery-table-body")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-view-session]");
            if (button) {
                openDrawer(button.dataset.viewSession, button);
                return;
            }
            const row = event.target.closest("tr[data-session-id]");
            if (!row) return;
            const rowButton = row.querySelector("button[data-view-session]");
            openDrawer(row.dataset.sessionId, rowButton || row);
        });
        $("battery-drawer-close")?.addEventListener("click", () => closeDrawer(true));
        $("battery-drawer-backdrop")?.addEventListener("click", () => closeDrawer(true));
        document.addEventListener("keydown", handleDrawerKeydown);
        window.addEventListener("resize", handleResize);
    }

    function bindChartEvents() {
        heatmapChart?.on("click", (params) => {
            if (!params || !Array.isArray(params.value)) return;
            const hour = Number(params.value[0]);
            const weekday = Number(params.value[1]);
            if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(weekday)) return;
            const cell = currentHeatmapMeta[weekday]?.[hour];
            if (!cell || cell.samples === 0) return;
            setDetailFilter(
                { type: "cell", weekday, hour },
                `已定位${WEEKDAY_LABELS[weekday]} ${formatHourRange(hour)}的会话`,
            );
        });
        trendChart?.on("click", (params) => {
            if (!params || params.dataIndex == null) return;
            const point = currentTrend[params.dataIndex];
            if (!point || point.value === null) return;
            setDetailFilter({ type: "day", date: point.date }, `已定位 ${point.date} 的会话`);
        });
        reasonChart?.on("click", (params) => {
            if (!params || params.dataIndex == null) return;
            const item = currentReasons[params.dataIndex];
            if (!item) return;
            const nextReason = state.reason === item.raw ? "" : item.raw;
            state.reason = nextReason;
            state.status = nextReason ? "abnormal" : state.status;
            state.detailFilter = null;
            state.page = 1;
            renderAll();
            announce(nextReason ? `异常原因已筛选为${item.label}` : "异常原因已恢复为全部原因");
        });
    }

    function handleResize() {
        if (resizeFrame) return;
        resizeFrame = window.requestAnimationFrame(() => {
            resizeFrame = 0;
            [heatmapChart, trendChart, reasonChart].forEach((chart) => {
                if (chart) chart.resize();
            });
        });
    }

    function showChartInitError(message) {
        ["battery-heatmap-chart", "battery-trend-chart", "battery-reason-chart"].forEach((id) => {
            const container = $(id);
            if (container) container.innerHTML = `<div class="battery-chart-error">${escapeHtml(message)}</div>`;
        });
    }

    function initCharts() {
        if (!window.echarts) {
            showChartInitError("图表组件加载失败，KPI 与会话明细仍可正常查看。");
            return false;
        }
        try {
            heatmapChart = window.echarts.init($("battery-heatmap-chart"), null, { renderer: "canvas" });
            trendChart = window.echarts.init($("battery-trend-chart"), null, { renderer: "canvas" });
            reasonChart = window.echarts.init($("battery-reason-chart"), null, { renderer: "canvas" });
            return true;
        } catch (error) {
            [heatmapChart, trendChart, reasonChart].forEach((chart) => {
                if (chart) chart.dispose();
            });
            heatmapChart = null;
            trendChart = null;
            reasonChart = null;
            showChartInitError("图表初始化失败，KPI 与会话明细仍可正常查看。");
            console.error("初始化电池监测图表失败", error);
            return false;
        }
    }

    function showLoadError(error) {
        console.error("加载电池监测数据失败", error);
        state.loaded = false;
        const box = $("battery-load-error");
        if (box) {
            box.hidden = false;
            let message = "电池监测数据加载失败，请稍后刷新重试。";
            if (error && error.name === "AbortError") {
                message = "数据库响应较慢，等待超时。请稍后刷新重试（数据表可能已有数据）。";
            } else if (error && /请求失败（5\d\d）/.test(String(error.message || ""))) {
                message = "后端读取数据库失败，请稍后刷新重试（不一定是表中没有数据）。";
            }
            box.textContent = message;
        }
        setText("battery-heading-note", "加载失败");
        setText("battery-scope-range", "当前范围：加载失败");
        setText("battery-scope-scale", "规模参考：--");
        [
            "kpi-battery-sessions",
            "kpi-battery-abnormal-sessions",
            "kpi-battery-abnormal-rate",
            "kpi-battery-abnormal-hours",
            "kpi-battery-avg-soc",
            "kpi-battery-max-temp",
        ].forEach((id) => setText(id, "--"));
        showChartMessage(heatmapChart, "电池监测数据加载失败，请稍后重试");
        showChartMessage(trendChart, "电池监测数据加载失败，请稍后重试");
        showChartMessage(reasonChart, "电池监测数据加载失败，请稍后重试");
        const body = $("battery-table-body");
        if (body) body.innerHTML = '<tr><td colspan="10" class="table-status">电池监测数据加载失败，请稍后重试。</td></tr>';
        setText("battery-result-count", "加载失败");
        setText("battery-table-meta", "加载失败");
        const pages = $("battery-pagination-pages");
        if (pages) pages.innerHTML = "";
        const prev = $("battery-prev-page");
        const next = $("battery-next-page");
        if (prev) prev.disabled = true;
        if (next) next.disabled = true;
        const activeFilter = $("battery-active-filter");
        if (activeFilter) activeFilter.hidden = true;
        syncControls();
    }

    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 75000);
        try {
            const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
            if (!response.ok) {
                let detail = "";
                try {
                    const body = await response.json();
                    detail = body.error || "";
                } catch (error) {
                    detail = "";
                }
                throw new Error(detail || `请求失败（${response.status}）`);
            }
            return await response.json();
        } finally {
            window.clearTimeout(timeout);
        }
    }

    async function loadData() {
        try {
            const payload = await fetchJson(API_URL);
            const rows = Array.isArray(payload.rows) ? payload.rows : [];
            state.rows = rows;
            const built = buildSessions(rows);
            state.sessionsById = built.sessionsById;
            state.sessionList = built.sessionList;
            const dates = rows.map((row) => row.stat_date).filter(Boolean).sort();
            if (dates.length) {
                state.minDate = dates[0];
                state.maxDate = dates[dates.length - 1];
            } else {
                state.minDate = "";
                state.maxDate = "";
            }
            state.startDate = state.minDate;
            state.endDate = state.maxDate;
            state.status = "";
            state.reason = "";
            state.heatmapMetric = "abnormal";
            state.trendMetric = "abnormal";
            state.detailFilter = null;
            state.search = "";
            state.tableSort = "abnormal_first";
            state.pageSize = 20;
            state.page = 1;
            state.loaded = true;
            setText(
                "battery-heading-note",
                `历史采样 · ${formatCount(state.sessionList.length)} 个会话 · ${formatCount(rows.length)} 条小时记录`,
            );
            renderAll();
        } catch (error) {
            showLoadError(error);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        bindEvents();
        if (initCharts()) {
            bindChartEvents();
            showChartMessage(heatmapChart, "正在加载电池监测数据...");
            showChartMessage(trendChart, "正在加载电池监测数据...");
            showChartMessage(reasonChart, "正在加载电池监测数据...");
        }
        syncControls();
        loadData();
    });
})();
