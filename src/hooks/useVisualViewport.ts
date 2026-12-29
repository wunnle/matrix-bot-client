import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";

/**
 * Keep --vv-top / --vv-height in sync with the visual viewport so the
 * fixed .layout container tracks the visible area (iOS keyboard, pinch
 * zoom, Safari's focused-input reveal scroll). Call once at the layout
 * level — the vars are global.
 */
export function useVisualViewportVars() {
  useEffect(() => {
    const root = document.documentElement;

    if (Capacitor.isNativePlatform()) {
      // In the Capacitor webview (Keyboard resize: 'none') visualViewport
      // never reflects the keyboard — drive the vars from the native
      // keyboard events instead.
      const handles: PluginListenerHandle[] = [];
      let raised: Element | null = null;
      const raise = (footer: Element | null) => {
        if (raised !== footer) raised?.classList.remove("chat-footer--raised");
        footer?.classList.add("chat-footer--raised");
        raised = footer;
      };
      const mayType = (el: Element | null) =>
        !!el && (/^(INPUT|TEXTAREA|IFRAME)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
      let watch: ReturnType<typeof setInterval> | undefined;
      const clear = () => {
        root.style.removeProperty("--vv-top");
        root.style.removeProperty("--vv-height");
        root.style.removeProperty("--vv-safe-bottom");
        root.style.removeProperty("--kb-inset");
        root.classList.remove("kb-over-layout");
        raise(null);
        clearInterval(watch);
      };
      // Typing in a chat's own composer raises just that bar over a layout
      // that keeps its full height (.kb-over-layout, chat-footer.css). Search
      // and the sheets lie over the layout and fit themselves to --vv-height,
      // so it keeps its height for those too. Any other field sits in the
      // flow, so there the layout still shrinks to fit.
      // The bar stays raised until the keyboard goes, not until the field
      // blurs: tapping Send blurs it first, and a bar that dropped right then
      // would slide out from under the tap.
      const pickMode = () => {
        const el = document.activeElement;
        if (root.style.getPropertyValue("--kb-inset") === "" || !mayType(el)) return;
        const footer = el!.closest(".chat-view > .chat-footer");
        raise(footer);
        root.classList.toggle("kb-over-layout", !!footer || !!el!.closest(".cmdk-overlay, .room-editor-overlay"));
      };
      document.addEventListener("focusin", pickMode);
      Keyboard.addListener("keyboardWillShow", (info) => {
        root.style.setProperty("--vv-top", "0px");
        root.style.setProperty("--vv-height", `${window.innerHeight - info.keyboardHeight}px`);
        root.style.setProperty("--vv-safe-bottom", "0px");
        root.style.setProperty("--kb-inset", `${info.keyboardHeight}px`);
        pickMode();
        // A split or undocked iPad keyboard can close without iOS ever sending
        // keyboardWillHide, which left the layout short for good. No field
        // focused means no keyboard, so restore the height then too. Polled,
        // because WebKit fires no focusout for a focused field that is removed
        // (search closing). Twice in a row, because a tap on Send or on another
        // field blurs the first one before it lands. A focused iframe may hold
        // the field itself.
        clearInterval(watch);
        let misses = 0;
        watch = setInterval(() => {
          misses = mayType(document.activeElement) ? 0 : misses + 1;
          if (misses >= 2) clear();
        }, 150);
      }).then((h) => handles.push(h));
      Keyboard.addListener("keyboardWillHide", clear).then((h) => handles.push(h));

      return () => {
        handles.forEach((h) => h.remove());
        document.removeEventListener("focusin", pickMode);
        clear();
      };
    }

    const vv = window.visualViewport;
    if (!vv) return;
    let settleTimers: ReturnType<typeof setTimeout>[] = [];

    function editableFocused(): boolean {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
    }

    function update() {
      // Track the visual viewport only while the keyboard can possibly be
      // open (an editable element is focused). iOS standalone PWAs can skip
      // the final vv resize when the keyboard closes or when the app is
      // backgrounded mid-animation and resumed, leaving stale (short)
      // values — a permanent "chin" below the layout. With no editable
      // focused there is no keyboard, so fall back to the plain viewport.
      if (editableFocused()) {
        root.style.setProperty("--vv-top", `${vv!.offsetTop}px`);
        root.style.setProperty("--vv-height", `${vv!.height}px`);
      } else {
        root.style.removeProperty("--vv-top");
        root.style.removeProperty("--vv-height");
      }
    }

    function settle() {
      // Focus changes race the keyboard animation and iOS's last resize
      // event can lag or never come — re-check a few times as it settles.
      settleTimers.forEach(clearTimeout);
      settleTimers = [100, 300, 600].map((ms) => setTimeout(update, ms));
      update();
    }

    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", settle);
    document.addEventListener("focusout", settle);
    document.addEventListener("visibilitychange", settle);
    return () => {
      settleTimers.forEach(clearTimeout);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", settle);
      document.removeEventListener("focusout", settle);
      document.removeEventListener("visibilitychange", settle);
    };
  }, []);
}

/**
 * Run a callback when the visual viewport resizes (keyboard show/hide,
 * pinch zoom) — deliberately not on vv scroll, so panning around with
 * the keyboard open doesn't retrigger it. Always invokes the latest
 * callback, so callers may pass an inline closure.
 */
export function useVisualViewportResize(onResize: () => void, enabled = true) {
  const onResizeRef = useRef(onResize);
  useEffect(() => {
    onResizeRef.current = onResize;
  });

  useEffect(() => {
    if (!enabled) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const handler = () => onResizeRef.current();
    vv.addEventListener("resize", handler);
    return () => vv.removeEventListener("resize", handler);
  }, [enabled]);
}
