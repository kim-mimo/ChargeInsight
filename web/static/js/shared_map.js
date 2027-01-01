(() => {
    "use strict";

    const DEFAULT_CENTER = [113.6254, 34.7466];
    let loadPromise = null;

    function patchAccessibility(container) {
        const apply = () => {
            container.querySelectorAll("img:not([alt])").forEach((image) => {
                image.setAttribute("alt", "");
                image.setAttribute("aria-hidden", "true");
            });
            container.querySelectorAll("iframe").forEach((frame) => {
                if (!frame.getAttribute("title")) {
                    frame.setAttribute("title", "高德地图内部渲染层");
                }
                if ((frame.getAttribute("src") || "").startsWith("javascript:")) {
                    frame.setAttribute("tabindex", "-1");
                    frame.setAttribute("aria-hidden", "true");
                }
            });
        };

        apply();
        if (typeof window.MutationObserver !== "function") return null;
        const observer = new window.MutationObserver(apply);
        observer.observe(container, { childList: true, subtree: true });
        return observer;
    }

    function initMap({ containerId, center = DEFAULT_CENTER, zoom = 11 }) {
        if (!window.AMap) {
            throw new Error("高德地图 JS API 未加载");
        }
        const container = document.getElementById(containerId);
        if (!container) {
            throw new Error(`地图容器不存在：${containerId}`);
        }

        const map = new window.AMap.Map(container, {
            viewMode: "2D",
            zoom,
            center,
            resizeEnable: true,
        });
        map.addControl(new window.AMap.Scale());
        map.addControl(new window.AMap.ToolBar());

        const observer = patchAccessibility(container);
        const handleResize = () => {
            if (map) map.resize();
        };
        window.addEventListener("resize", handleResize);

        return { map, observer, handleResize, container };
    }

    function createStationCircle({
        lng,
        lat,
        radius,
        fillColor,
        fillOpacity,
        selected = false,
        zIndex = 10,
        onClick,
    }) {
        const marker = new window.AMap.CircleMarker({
            center: [lng, lat],
            radius,
            strokeColor: selected ? "#10233f" : "#ffffff",
            strokeWeight: selected ? 4 : 2,
            strokeOpacity: 1,
            fillColor,
            fillOpacity: fillOpacity ?? (selected ? 1 : 0.82),
            zIndex: selected ? 200 : zIndex,
            cursor: "pointer",
        });
        if (typeof onClick === "function") {
            marker.on("click", onClick);
        }
        return marker;
    }

    function loadAMap({ key, version = "2.0", plugins = [], timeoutMs = 15000 }) {
        if (window.AMap) return Promise.resolve(window.AMap);
        if (!key) {
            return Promise.reject(new Error("高德地图 JS API Key 未配置"));
        }
        if (loadPromise) return loadPromise;

        loadPromise = new Promise((resolve, reject) => {
            let settled = false;
            const script = document.createElement("script");
            script.async = true;
            script.dataset.chargerAmap = "true";

            const params = new URLSearchParams({ v: version, key });
            if (plugins.length) params.set("plugin", plugins.join(","));
            script.src = `https://webapi.amap.com/maps?${params.toString()}`;

            const finish = (error) => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                script.onload = null;
                script.onerror = null;
                if (error) {
                    script.remove();
                    loadPromise = null;
                    reject(error);
                    return;
                }
                if (window.AMap) resolve(window.AMap);
                else {
                    script.remove();
                    loadPromise = null;
                    reject(new Error("高德地图 JS API 未正确加载"));
                }
            };
            const timer = window.setTimeout(
                () => finish(new Error("高德地图 JS API 加载超时，请检查网络")),
                timeoutMs,
            );

            script.onload = () => finish();
            script.onerror = () => finish(new Error("高德地图 JS API 加载失败"));
            document.head.appendChild(script);
        });
        return loadPromise;
    }

    window.ChargerMapCore = Object.freeze({
        DEFAULT_CENTER,
        initMap,
        createStationCircle,
        loadAMap,
    });
})();
