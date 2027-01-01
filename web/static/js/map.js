(() => {
    "use strict";

    const API_URL = "/api/station-operation/map";
    const ZHENGZHOU_CENTER = [113.6254, 34.7466];
    const MAP_MARKER_RADIUS = 9;
    const FOCUS_ZOOM = 12;

    const FACILITY_TYPES = {
        1: { name: "交流电", color: "#64748b" },
        2: { name: "直流电", color: "#0f766e" },
        3: { name: "交直流一体", color: "#1d4ed8" },
        4: { name: "其他类", color: "#b45309" },
    };
    const FALLBACK_FACILITY = FACILITY_TYPES[4];

    const METRICS = {
        station_cnt: {
            label: "站点数",
            unit: "个",
            field: "station_cnt",
            kind: "count",
        },
        kwh: {
            label: "充电量",
            unit: "kWh",
            field: "total_kwh",
            kind: "decimal",
        },
        fee: {
            label: "费用",
            unit: "元",
            field: "total_fee",
            kind: "decimal",
        },
        order: {
            label: "订单数",
            unit: "单",
            field: "order_cnt",
            kind: "count",
        },
    };

    const state = {
        metric: "station_cnt",
        payload: null,
        points: [],
        selectedAddress: null,
        lastSelectedIndex: -1,
        rankingScrollTop: 0,
        map: null,
        markers: [],
        selectedLabel: null,
    };

    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });

    const $ = (id) => document.getElementById(id);

    function formatCount(value) {
        const number = Number(value);
        return Number.isFinite(number) ? intFmt.format(number) : "--";
    }

    function formatDecimal(value) {
        const number = Number(value);
        return Number.isFinite(number) ? decFmt.format(number) : "--";
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
        })[character]);
    }

    function shortAddress(address) {
        return String(address || "").replace(/^河南省郑州市/, "");
    }

    function setStatus(message, type) {
        const element = $("map-status");
        if (!element) return;
        element.textContent = message;
        element.classList.remove("is-ready", "is-error");
        if (type) element.classList.add(`is-${type}`);
    }

    function showMapError(message) {
        setStatus(message, "error");
        const mapElement = $("station-map");
        if (mapElement) mapElement.hidden = true;
        const errorElement = $("map-error");
        if (errorElement) {
            errorElement.textContent = message;
            errorElement.hidden = false;
        }
    }

    function showRankingState(message, isError) {
        const body = $("station-detail-body");
        if (!body) return;
        const toolbar = $("station-rank-toolbar");
        if (toolbar) {
            toolbar.hidden = true;
            toolbar.innerHTML = "";
        }
        body.innerHTML = `<div class="station-rank-state${isError ? " is-error" : ""}" role="status">${escapeHtml(message)}</div>`;
    }

    function getMetricValue(point, metric) {
        const meta = METRICS[metric];
        if (!meta) return 0;
        const value = Number(point[meta.field]);
        return Number.isFinite(value) ? value : 0;
    }

    function formatMetricValue(point, metric) {
        const meta = METRICS[metric] || METRICS.station_cnt;
        const value = getMetricValue(point, metric);
        return meta.kind === "count" ? formatCount(value) : formatDecimal(value);
    }

    function getDominantFacility(point) {
        const totals = new Map();
        for (const station of point.stations || []) {
            const rawType = Number(station.facility_type);
            const type = FACILITY_TYPES[rawType] ? rawType : 4;
            const kwh = Number(station.total_kwh);
            totals.set(type, (totals.get(type) || 0) + (Number.isFinite(kwh) ? kwh : 0));
        }

        let dominantType = 4;
        let bestValue = -1;
        totals.forEach((value, type) => {
            if (value > bestValue || (value === bestValue && type < dominantType)) {
                bestValue = value;
                dominantType = type;
            }
        });
        return FACILITY_TYPES[dominantType] || FALLBACK_FACILITY;
    }

    function updateMapStatus() {
        if (!state.map || !state.payload) return;

        if (state.selectedAddress) {
            const selectedPoint = state.points.find((point) => point.address === state.selectedAddress);
            if (selectedPoint) {
                setStatus(
                    `已选择：${shortAddress(selectedPoint.address)} · ${formatCount(selectedPoint.station_cnt)} 个站点 · ${formatCount(selectedPoint.device_count)} 台设备`,
                    "ready",
                );
                return;
            }
        }

        const pointCount = Number(state.payload.point_count) || state.points.length;
        const stationCount = state.points.reduce((sum, point) => sum + (Number(point.station_cnt) || 0), 0);
        const missingCount = Array.isArray(state.payload.missing_addresses)
            ? state.payload.missing_addresses.length
            : 0;
        const missingText = missingCount ? `；${missingCount} 个地址缺少坐标已跳过` : "";
        setStatus(
            `地图已加载：${pointCount} 个地址点位，覆盖 ${stationCount} 个站点 · 圆点大小固定，颜色按主要设施类型区分${missingText}`,
            "ready",
        );
    }

    function renderRanking() {
        const body = $("station-detail-body");
        if (!body) return;
        const toolbar = $("station-rank-toolbar");

        const meta = METRICS[state.metric] || METRICS.station_cnt;
        const sorted = state.points
            .map((point, index) => ({ point, index, value: getMetricValue(point, state.metric) }))
            .sort((left, right) => right.value - left.value || left.index - right.index);

        if (!sorted.length) {
            showRankingState("暂无可用的地址排行数据", true);
            return;
        }

        const maximum = Math.max(1, ...sorted.map((item) => item.value));
        const tabsHtml = Object.entries(METRICS).map(([key, item]) => `
            <button type="button"
                    class="station-rank-tab${key === state.metric ? " active" : ""}"
                    data-rank-metric="${key}"
                    aria-pressed="${key === state.metric}"
                    aria-controls="station-rank-list">${item.label}</button>
        `).join("");

        const rowsHtml = sorted.map(({ point, index, value }, order) => {
            const facility = point.dominantFacility || FALLBACK_FACILITY;
            const width = Math.max(4, Math.min(100, (value / maximum) * 100));
            const displayValue = formatMetricValue(point, state.metric);
            const accessibleLabel = `第 ${order + 1} 名，${shortAddress(point.address)}，${meta.label} ${displayValue} ${meta.unit}`;
            return `
                <li class="station-rank-entry">
                    <button type="button"
                            class="station-rank-item"
                            data-point-index="${index}"
                            aria-label="${escapeHtml(accessibleLabel)}">
                        <span class="station-rank-no">${order + 1}</span>
                        <span class="station-rank-main">
                            <span class="station-rank-address">${escapeHtml(shortAddress(point.address))}</span>
                            <span class="station-rank-sub">
                                ${escapeHtml(point.district || "未知")}
                                <span aria-hidden="true">·</span>
                                <i class="station-rank-dot" style="background-color: ${facility.color};" aria-hidden="true"></i>
                                <span>${escapeHtml(facility.name)}为主</span>
                            </span>
                            <span class="station-rank-bar-track" aria-hidden="true">
                                <span class="station-rank-bar" style="width: ${width.toFixed(2)}%;"></span>
                            </span>
                        </span>
                        <strong class="station-rank-value">${displayValue}<small>${meta.unit}</small></strong>
                    </button>
                </li>
            `;
        }).join("");

        if (toolbar) {
            toolbar.innerHTML = `
                <div class="station-rank-tabs" role="group" aria-label="地址排行指标">
                    ${tabsHtml}
                </div>
                <p class="station-rank-note">按${meta.label}降序 · 条形长度表示${meta.label}</p>
            `;
            toolbar.hidden = false;
        }

        body.innerHTML = `
            <ol class="station-rank-list" id="station-rank-list" aria-label="地址运营排行">
                ${rowsHtml}
            </ol>
        `;

        const kicker = document.querySelector("#detail-panel .detail-kicker");
        if (kicker) kicker.textContent = `全周期 · ${state.points.length} 个地址`;
        const title = $("detail-panel-title");
        if (title) {
            title.textContent = "地址运营排行";
            title.removeAttribute("tabindex");
        }
        const tag = $("detail-tag");
        if (tag) tag.hidden = true;
    }

    function buildDetailContent(point) {
        const stationRows = (point.stations || []).map((station) => {
            const facility = FACILITY_TYPES[Number(station.facility_type)] || FALLBACK_FACILITY;
            return `
                <div class="detail-station-item">
                    <div class="detail-station-name">${escapeHtml(station.station_name || "未命名站点")}</div>
                    <div class="detail-station-meta">
                        <span>${escapeHtml(facility.name)}</span>
                        <span>订单 ${formatCount(station.order_cnt)} 单</span>
                        <span>${formatDecimal(station.total_kwh)} kWh</span>
                        <span>${formatDecimal(station.total_fee)} 元</span>
                    </div>
                </div>
            `;
        }).join("");

        const precision = point.is_approximate ? "示意位置" : "定位结果";
        return `
            <div class="detail-metric-grid">
                <div class="detail-metric">
                    <span class="detail-metric-label">站点数量</span>
                    <strong class="detail-metric-value">${formatCount(point.station_cnt)} 个</strong>
                </div>
                <div class="detail-metric">
                    <span class="detail-metric-label">设备数量</span>
                    <strong class="detail-metric-value">${formatCount(point.device_count)} 台</strong>
                </div>
                <div class="detail-metric">
                    <span class="detail-metric-label">订单总数</span>
                    <strong class="detail-metric-value">${formatCount(point.order_cnt)} 单</strong>
                </div>
                <div class="detail-metric">
                    <span class="detail-metric-label">总充电量</span>
                    <strong class="detail-metric-value">${formatDecimal(point.total_kwh)} kWh</strong>
                </div>
                <div class="detail-metric">
                    <span class="detail-metric-label">总充电费用</span>
                    <strong class="detail-metric-value">${formatDecimal(point.total_fee)} 元</strong>
                </div>
            </div>
            <div class="detail-list-heading">
                <span>该地址下的站点</span>
                <span>${formatCount(point.station_cnt)} 个</span>
            </div>
            <div class="detail-station-list" tabindex="0" role="region" aria-label="该地址下的站点列表，可使用方向键滚动">${stationRows}</div>
            <div class="detail-actions">
                <button type="button" class="detail-clear-btn" id="detail-clear-btn" aria-label="返回地址运营排行">返回排行</button>
            </div>
        `;
    }

    function resetDetail() {
        const panel = $("detail-panel");
        if (panel) panel.classList.remove("has-selection");
        renderRanking();
    }

    function showStationDetail(point) {
        const kicker = document.querySelector("#detail-panel .detail-kicker");
        const title = $("detail-panel-title");
        const tag = $("detail-tag");
        const body = $("station-detail-body");
        const toolbar = $("station-rank-toolbar");
        const panel = $("detail-panel");
        const precision = point.is_approximate ? "示意位置" : "定位结果";

        if (kicker) kicker.textContent = "选中地址";
        if (title) title.textContent = point.address;
        if (tag) {
            tag.hidden = false;
            tag.textContent = `${point.district || "未知"} · ${precision}${point.level ? ` · ${point.level}` : ""}`;
        }
        if (toolbar) {
            toolbar.hidden = true;
            toolbar.innerHTML = "";
        }
        if (body) {
            body.innerHTML = buildDetailContent(point);
            body.scrollTop = 0;
        }
        if (panel) panel.classList.add("has-selection");
    }

    function focusMapOnPoint(point) {
        if (!state.map) return;
        const lng = Number(point.lng);
        const lat = Number(point.lat);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

        const currentZoom = Number(state.map.getZoom());
        if (!Number.isFinite(currentZoom) || currentZoom < FOCUS_ZOOM) {
            state.map.setZoom(FOCUS_ZOOM);
        }
        state.map.setCenter([lng, lat]);
    }

    function selectPoint(point, options = {}) {
        const source = options.source || "map";
        const moveFocus = Boolean(options.moveFocus);

        if (!state.selectedAddress) {
            const body = $("station-detail-body");
            state.rankingScrollTop = body ? body.scrollTop : 0;
        }

        state.lastSelectedIndex = state.points.indexOf(point);
        state.selectedAddress = point.address;
        renderMarkers(false);
        showStationDetail(point);
        updateMapStatus();

        if (source === "ranking") focusMapOnPoint(point);

        if (moveFocus) {
            const title = $("detail-panel-title");
            if (title) {
                title.setAttribute("tabindex", "-1");
                title.focus({ preventScroll: true });
            }
        }
    }

    function clearSelection(returnFocus) {
        const previousIndex = state.lastSelectedIndex;
        state.selectedAddress = null;
        state.lastSelectedIndex = -1;
        renderMarkers(false);
        resetDetail();
        updateMapStatus();

        const body = $("station-detail-body");
        if (body) body.scrollTop = state.rankingScrollTop;

        if (returnFocus) {
            const selector = previousIndex >= 0
                ? `.station-rank-item[data-point-index="${previousIndex}"]`
                : ".station-rank-item";
            const target = document.querySelector(selector) || document.querySelector(".station-rank-item");
            if (target) target.focus({ preventScroll: true });
        }
    }

    function setMetric(metric) {
        if (!METRICS[metric] || metric === state.metric) return;
        state.metric = metric;
        if (state.selectedAddress) return;

        const body = $("station-detail-body");
        state.rankingScrollTop = 0;
        renderRanking();
        if (body) body.scrollTop = 0;

        const activeTab = document.querySelector(`.station-rank-tab[data-rank-metric="${metric}"]`);
        if (activeTab) activeTab.focus({ preventScroll: true });
        updateMapStatus();
    }

    function initMap() {
        if (!window.AMap || !window.ChargerMapCore) {
            showMapError("地图暂不可用，地址排行数据不受影响。");
            return false;
        }
        if (state.map) return true;

        try {
            const handle = window.ChargerMapCore.initMap({
                containerId: "station-map",
                center: ZHENGZHOU_CENTER,
                zoom: 11,
            });
            state.map = handle.map;
            return true;
        } catch (error) {
            console.error("地图初始化失败", error);
            state.map = null;
            showMapError("地图初始化失败，请检查高德地图配置或网络连接。");
            return false;
        }
    }

    function clearMarkers() {
        if (state.map) {
            if (state.selectedLabel) {
                state.map.remove(state.selectedLabel);
                state.selectedLabel = null;
            }
            if (state.markers.length) {
                state.map.remove(state.markers);
                state.markers = [];
            }
        }
        state.markers = [];
        state.selectedLabel = null;
    }

    function renderSelectedLabel(point) {
        if (!state.map || !point || !window.AMap) return;
        const lng = Number(point.lng);
        const lat = Number(point.lat);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

        const labelContent = document.createElement("div");
        labelContent.className = "station-map-label";
        labelContent.textContent = shortAddress(point.address);
        labelContent.setAttribute("aria-hidden", "true");

        const label = new window.AMap.Marker({
            position: [lng, lat],
            content: labelContent,
            offset: new window.AMap.Pixel(0, 0),
            zIndex: 300,
            bubble: true,
        });
        label.setMap(state.map);
        state.selectedLabel = label;
    }

    function renderMarkers(fitView) {
        if (!state.map || !state.points.length) return;
        clearMarkers();

        state.points.forEach((point) => {
            const facility = point.dominantFacility || FALLBACK_FACILITY;
            const selected = point.address === state.selectedAddress;
            const marker = window.ChargerMapCore.createStationCircle({
                lng: point.lng,
                lat: point.lat,
                radius: MAP_MARKER_RADIUS,
                fillColor: facility.color,
                fillOpacity: selected ? 1 : 0.92,
                selected,
                zIndex: 100 + (Number(point.station_cnt) || 0),
                onClick: () => selectPoint(point, { source: "map" }),
            });
            state.markers.push(marker);
        });
        state.map.add(state.markers);

        if (state.selectedAddress) {
            const selectedPoint = state.points.find((point) => point.address === state.selectedAddress);
            if (selectedPoint) renderSelectedLabel(selectedPoint);
        }

        if (fitView && state.markers.length) {
            state.map.setFitView(state.markers);
        }
    }

    async function loadMapData() {
        // 地图脚本不可用时，保留初始化阶段给出的错误提示，避免被加载文案覆盖。
        if (state.map) setStatus("正在加载地图数据...", "");
        try {
            const response = await fetch(API_URL, { headers: { Accept: "application/json" } });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            state.payload = payload;
            const rawPoints = Array.isArray(payload.points) ? payload.points : [];
            state.points = rawPoints.map((point) => ({
                ...point,
                dominantFacility: getDominantFacility(point),
            }));

            if (!state.points.length) {
                showMapError("暂无可定位的地址点位。");
                showRankingState("暂无可用的地址排行数据", true);
                return;
            }

            if (state.map) renderMarkers(true);
            renderRanking();
            updateMapStatus();
        } catch (error) {
            console.error("地图数据加载失败", error);
            showMapError("地图数据加载失败，请确认 Flask 服务与数据库连接正常。");
            showRankingState("地址排行数据加载失败，请刷新页面重试。", true);
        }
    }

    function bindEvents() {
        const panel = $("detail-panel");
        if (!panel) return;

        panel.addEventListener("click", (event) => {
            const tab = event.target.closest(".station-rank-tab");
            if (tab) {
                setMetric(tab.dataset.rankMetric);
                return;
            }

            const backButton = event.target.closest("#detail-clear-btn");
            if (backButton) {
                clearSelection(true);
                return;
            }

            const row = event.target.closest(".station-rank-item");
            if (row) {
                const point = state.points[Number(row.dataset.pointIndex)];
                if (point) selectPoint(point, { source: "ranking", moveFocus: true });
            }
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        bindEvents();
        initMap();
        loadMapData();
    });
})();
