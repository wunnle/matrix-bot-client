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
      const clear = () => {
        root.style.removeProperty("--vv-top");
        root.style.removeProperty("--vv-height");
        root.style.removeProperty("--vv-safe-bottom");
        root.style.removeProperty("--kb-inset");
        root.classList.remove("kb-composer");
      };
      // Typing in a chat's own composer raises just that bar over a layout
      // that keeps its full height (.kb-composer, chat-footer.css). Any other
      // field sits in the flow, so there the layout still shrinks to fit.
      const pickMode = () => {
        const keyboardUp = root.style.getPropertyValue("--kb-inset") !== "";
        const inComposer = !!document.activeElement?.closest(".chat-view > .chat-footer");
        root.classList.toggle("kb-composer", keyboardUp && inComposer);
      };
      document.addEventListener("focusin", pickMode);
      Keyboard.addListener("keyboardWillShow", (info) => {
        root.style.setProperty("--vv-top", "0px");
        root.style.setProperty("--vv-height", `${window.innerHeight - info.keyboardHeight}px`);
        root.style.setProperty("--vv-safe-bottom", "0px");
        root.style.setProperty("--kb-inset", `${info.keyboardHeight}px`);
        pickMode();
      }).then((h) => handles.push(h));
      Keyboard.addListener("keyboardWillHide", clear).then((h) => handles.push(h));

      // A split or undocked iPad keyboard can close without iOS ever sending
      // keyboardWillHide, which left the layout short for good. Nothing
      // focused means no keyboard, so restore the height then too. Delayed,
      // because moving between two fields blurs the first one while the
      // keyboard stays up. A focused iframe may hold the field itself.
      let blurTimer: ReturnType<typeof setTimeout> | undefined;
      const onFocusOut = () => {
        clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
          const el = document.activeElement as HTMLElement | null;
          const mayType = !!el && (/^(INPUT|TEXTAREA|IFRAME)$/.test(el.tagName) || el.isContentEditable);
          if (!mayType) clear();
        }, 300);
      };
      document.addEventListener("focusout", onFocusOut);
      return () => {
        handles.forEach((h) => h.remove());
        clearTimeout(blurTimer);
        document.removeEventListener("focusin", pickMode);
        document.removeEventListener("focusout", onFocusOut);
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
