(() => {
    "use strict";

    document.addEventListener("DOMContentLoaded", () => {
        const nav = document.getElementById("module-subnav");
        if (!nav) return;

        const header = document.querySelector(".topbar-shell");
        const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
        const items = Array.from(nav.querySelectorAll(".subnav-link[href^='#']"))
            .map((link) => {
                const id = link.dataset.subnavTarget || link.getAttribute("href").slice(1);
                return { link, id, target: document.getElementById(id) };
            })
            .filter((item) => item.target);

        if (!items.length) return;

        let activeId = null;
        let ticking = false;

        function setActive(id) {
            if (id === activeId) return;
            activeId = id;
            items.forEach((item) => {
                const active = item.id === id;
                item.link.classList.toggle("is-active", active);
                if (active) item.link.setAttribute("aria-current", "location");
                else item.link.removeAttribute("aria-current");
            });
        }

        function updateActive() {
            ticking = false;
            const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
            const threshold = headerBottom + 24;
            let current = items[0].id;

            for (const item of items) {
                if (item.target.getBoundingClientRect().top <= threshold) current = item.id;
                else break;
            }

            const documentBottom = window.scrollY + window.innerHeight;
            const scrollable = document.documentElement.scrollHeight > window.innerHeight + 8;
            if (scrollable && documentBottom >= document.documentElement.scrollHeight - 4) {
                current = items[items.length - 1].id;
            }
            setActive(current);
        }

        function scheduleUpdate() {
            if (ticking) return;
            ticking = true;
            window.requestAnimationFrame(updateActive);
        }

        function scrollToItem(item, updateHash = true) {
            setActive(item.id);
            item.target.scrollIntoView({
                behavior: prefersReducedMotion.matches ? "auto" : "smooth",
                block: "start",
            });
            if (updateHash) {
                window.history.replaceState(null, "", `#${item.id}`);
            }
        }

        items.forEach((item) => {
            item.link.addEventListener("click", (event) => {
                event.preventDefault();
                scrollToItem(item);
            });
        });

        window.addEventListener("scroll", scheduleUpdate, { passive: true });
        window.addEventListener("resize", scheduleUpdate);

        if (window.location.hash) {
            const initial = items.find((item) => `#${item.id}` === window.location.hash);
            if (initial) {
                window.requestAnimationFrame(() => scrollToItem(initial, false));
                return;
            }
        }

        updateActive();
    });
})();
