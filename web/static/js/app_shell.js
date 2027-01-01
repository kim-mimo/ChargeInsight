(() => {
    "use strict";

    const STORAGE_KEY = "charger-dashboard-sidebar-collapsed";
    const mobileQuery = window.matchMedia("(max-width: 960px)");

    let savedCollapsed = false;

    function readSavedState() {
        try {
            return window.localStorage.getItem(STORAGE_KEY) === "1";
        } catch (error) {
            return false;
        }
    }

    function saveState(collapsed) {
        try {
            window.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
        } catch (error) {
            // 本地存储不可用时仅影响偏好记忆，不影响导航使用。
        }
    }

    function notifyLayoutChange() {
        window.requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
        // 侧栏宽度有 0.2s 过渡，结束后再通知一次，让 ECharts 与高德地图得到最终尺寸。
        window.setTimeout(() => window.dispatchEvent(new Event("resize")), 260);
    }

    document.addEventListener("DOMContentLoaded", () => {
        const shell = document.getElementById("app-shell");
        const sidebar = document.getElementById("sidebar");
        const toggle = document.getElementById("sidebar-toggle");
        const mobileButton = document.getElementById("mobile-menu-btn");
        const backdrop = document.getElementById("sidebar-backdrop");
        if (!shell || !sidebar || !toggle) return;

        const isMobile = () => mobileQuery.matches;
        savedCollapsed = readSavedState();

        function syncDesktopToggle() {
            const collapsed = shell.classList.contains("is-collapsed");
            toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
            toggle.setAttribute("aria-label", collapsed ? "展开导航栏" : "折叠导航栏");
            toggle.title = collapsed ? "展开导航栏" : "折叠导航栏";
            const text = toggle.querySelector(".toggle-text");
            if (text) text.textContent = collapsed ? "展开导航" : "收起导航";
        }

        function setDesktopCollapsed(collapsed, persist = true) {
            savedCollapsed = collapsed;
            shell.classList.toggle("is-collapsed", collapsed);
            if (persist) saveState(collapsed);
            syncDesktopToggle();
            notifyLayoutChange();
        }

        function closeMobileNav() {
            shell.classList.remove("is-nav-open");
            document.body.classList.remove("nav-open");
            if (mobileButton) mobileButton.setAttribute("aria-expanded", "false");
            if (!isMobile()) return;
            shell.classList.toggle("is-collapsed", savedCollapsed);
            syncDesktopToggle();
            notifyLayoutChange();
        }

        function openMobileNav() {
            // 抽屉中始终展示完整标签；关闭后恢复桌面偏好。
            shell.classList.remove("is-collapsed");
            shell.classList.add("is-nav-open");
            document.body.classList.add("nav-open");
            if (mobileButton) mobileButton.setAttribute("aria-expanded", "true");
            const closeButton = sidebar.querySelector(".nav-item.is-active");
            if (closeButton) closeButton.focus({ preventScroll: true });
        }

        toggle.addEventListener("click", () => {
            if (isMobile()) return;
            setDesktopCollapsed(!shell.classList.contains("is-collapsed"));
        });

        if (mobileButton) {
            mobileButton.addEventListener("click", () => {
                if (shell.classList.contains("is-nav-open")) closeMobileNav();
                else openMobileNav();
            });
        }

        if (backdrop) backdrop.addEventListener("click", closeMobileNav);

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && shell.classList.contains("is-nav-open")) {
                closeMobileNav();
                if (mobileButton) mobileButton.focus({ preventScroll: true });
            }
        });

        sidebar.querySelectorAll("a.nav-item").forEach((link) => {
            link.addEventListener("click", () => {
                if (isMobile()) closeMobileNav();
            });
        });

        function syncForViewport() {
            if (isMobile()) {
                shell.classList.remove("is-nav-open", "is-collapsed");
                document.body.classList.remove("nav-open");
                if (mobileButton) mobileButton.setAttribute("aria-expanded", "false");
                syncDesktopToggle();
            } else {
                shell.classList.remove("is-nav-open");
                document.body.classList.remove("nav-open");
                if (mobileButton) mobileButton.setAttribute("aria-expanded", "false");
                setDesktopCollapsed(savedCollapsed, false);
            }
        }

        if (isMobile()) {
            shell.classList.remove("is-collapsed");
            syncDesktopToggle();
        } else {
            const hasSaved = (() => {
                try {
                    return window.localStorage.getItem(STORAGE_KEY) !== null;
                } catch (error) {
                    return false;
                }
            })();
            const initialCollapsed = hasSaved ? savedCollapsed : window.innerWidth < 1500;
            setDesktopCollapsed(initialCollapsed, false);
        }

        if (typeof mobileQuery.addEventListener === "function") {
            mobileQuery.addEventListener("change", syncForViewport);
        } else if (typeof mobileQuery.addListener === "function") {
            mobileQuery.addListener(syncForViewport);
        }
    });
})();
