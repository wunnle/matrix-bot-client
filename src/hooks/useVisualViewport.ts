import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { logConnection } from "../lib/connectionLog";

interface PadKeyboard { source: "guide" | "frame"; height: number; width: number }

/**
 * How far an iPad keyboard should push the compose bar up. Not at all for the
 * hardware keyboard's thin shortcut bar, a small floating keyboard, or one
 * dragged so high that a bar above it would leave the screen.
 */
function padKeyboardInset(height: number, width: number): number {
  if (height < 100 || height > window.innerHeight * 0.8) return 0;
  return width < window.innerWidth / 2 ? 0 : height;
}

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
      let unconfirmed = 0;
      const clear = () => {
        unconfirmed = 0;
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
        // The watch below lowered things, but iOS never said the keyboard went.
        // If it was still up it won't announce itself again either, so a field
        // taking focus brings the last height back.
        if (unconfirmed && mayType(el)) {
          logConnection(`keyboard: ${unconfirmed} again, on focus`);
          show(unconfirmed);
          return;
        }
        if (root.style.getPropertyValue("--kb-inset") === "" || !mayType(el)) return;
        const footer = el!.closest(".chat-view > .chat-footer");
        raise(footer);
        root.classList.toggle("kb-over-layout", !!footer || !!el!.closest(".cmdk-overlay, .room-editor-overlay"));
      };
      const show = (height: number) => {
        unconfirmed = 0;
        root.style.setProperty("--vv-top", "0px");
        root.style.setProperty("--vv-height", `${window.innerHeight - height}px`);
        root.style.setProperty("--vv-safe-bottom", "0px");
        root.style.setProperty("--kb-inset", `${height}px`);
        pickMode();
        // A split or undocked iPad keyboard can close without iOS ever sending
        // keyboardWillHide, which left the layout short for good. No field
        // focused means no keyboard, so restore the height then too. Polled,
        // because WebKit fires no focusout for a focused field that is removed
        // (search closing). Three in a row, because a tap on Send or on another
        // field blurs the first one before it lands, and only once a field has
        // had focus, as the keyboard can be announced first. A focused iframe
        // may hold the field itself.
        clearInterval(watch);
        let misses = 0;
        let typed = false;
        watch = setInterval(() => {
          if (mayType(document.activeElement)) { typed = true; misses = 0; return; }
          if (!typed || ++misses < 3) return;
          logConnection("keyboard: no field focused, lowered");
          clear();
          unconfirmed = height;
        }, 150);
      };
      document.addEventListener("focusin", pickMode);

      // iPadOS sends no show or hide for a split or undocked keyboard, so there
      // the native side also reports where the keyboard is (trackPadKeyboard in
      // AppDelegate.swift): by its layout guide, and by its frame in case the
      // guide never moves. Once the guide has seen a keyboard it alone decides.
      let guideWorks = false;
      let logTimer: ReturnType<typeof setTimeout> | undefined;
      const onPadKeyboard = (e: Event) => {
        const { source, height, width } = (e as CustomEvent<PadKeyboard>).detail;
        clearTimeout(logTimer);
        logTimer = setTimeout(() => logConnection(
          `keyboard: ${source} ${Math.round(height)}x${Math.round(width)} of ${window.innerHeight}x${window.innerWidth}${raised ? ", bar raised" : ""}`), 300);
        const inset = padKeyboardInset(height, width);
        if (source === "guide" && inset) guideWorks = true;
        if ((source === "guide") !== guideWorks) return;
        if (!inset) clear();
        // Nothing focused here: it is another app's keyboard, or a field is
        // about to take focus, which pickMode picks up.
        else if (root.style.getPropertyValue("--kb-inset") || mayType(document.activeElement)) show(inset);
        else unconfirmed = inset;
      };
      window.addEventListener("construct:keyboard", onPadKeyboard);

      Keyboard.addListener("keyboardWillShow", (info) => {
        if (guideWorks) return;
        show(info.keyboardHeight);
        const el = document.activeElement;
        logConnection(`keyboard: show ${Math.round(info.keyboardHeight)} of ${window.innerHeight}, ${el?.tagName.toLowerCase() ?? "-"}${raised ? ", bar raised" : ""}`);
      }).then((h) => handles.push(h));
      Keyboard.addListener("keyboardWillHide", () => {
        logConnection("keyboard: hide");
        if (!guideWorks) clear();
      }).then((h) => handles.push(h));

      return () => {
        handles.forEach((h) => h.remove());
        document.removeEventListener("focusin", pickMode);
        window.removeEventListener("construct:keyboard", onPadKeyboard);
        clearTimeout(logTimer);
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
