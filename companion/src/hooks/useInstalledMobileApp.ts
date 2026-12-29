import { useLayoutEffect, useState } from "react";

/** iPad mini logical points: 768×1024 (mini 5) and 744×1133 (mini 6/7), either orientation. */
const IPAD_MINI_SHORT_SIDE = 768;
const IPAD_MINI_LONG_SIDE = 1133;

const WIDTH_QUERY = `(max-width: ${IPAD_MINI_LONG_SIDE}px)`;
const HEIGHT_QUERY = `(max-height: ${IPAD_MINI_LONG_SIDE}px)`;
const SHORT_SIDE_QUERY = `(max-width: ${IPAD_MINI_SHORT_SIDE}px), (max-height: ${IPAD_MINI_SHORT_SIDE}px)`;

const STANDALONE_QUERY = "(display-mode: standalone), (display-mode: fullscreen)";

function fitsIpadMiniOrSmaller() {
  if (typeof window === "undefined") return false;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  const withinScreen =
    window.matchMedia(WIDTH_QUERY).matches && window.matchMedia(HEIGHT_QUERY).matches;
  return withinScreen && shortSide <= IPAD_MINI_SHORT_SIDE && longSide <= IPAD_MINI_LONG_SIDE;
}

function isInstalledDisplay() {
  if (typeof window === "undefined") return false;
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone || window.matchMedia(STANDALONE_QUERY).matches;
}

const BOTTOM_PADDING = "16px";
const PHONE_MAX_SHORT_SIDE = 600;

type SafeAreaInsets = { top: string; bottom: string };

function isIosTablet() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPad/.test(ua)) return true;
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

function isAndroidTablet() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Android/i.test(ua) && !/Mobile/i.test(ua);
}

function isTablet() {
  if (typeof window === "undefined") return false;
  if (isIosTablet() || isAndroidTablet()) return true;
  const shortSide = Math.min(window.innerWidth, window.innerHeight);
  return window.matchMedia("(pointer: coarse)").matches && shortSide >= PHONE_MAX_SHORT_SIDE;
}

function isPhone() {
  if (typeof window === "undefined" || isTablet()) return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPod/.test(ua)) return true;
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return true;
  const shortSide = Math.min(window.innerWidth, window.innerHeight);
  return window.matchMedia("(pointer: coarse)").matches && shortSide < PHONE_MAX_SHORT_SIDE;
}

function safeAreaTop(installed: boolean) {
  if (isPhone() && installed) return "calc(env(safe-area-inset-top) + 30px)";
  if (isTablet()) return "calc(env(safe-area-inset-top) + 10px)";
  return "16px";
}

function readSafeAreaInsets(installed: boolean): SafeAreaInsets {
  return { top: safeAreaTop(installed), bottom: BOTTOM_PADDING };
}

export function useInstalledMobileApp() {
  // Match the server markup, then measure before painting the hydrated page.
  const [active, setActive] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [safeAreaInsets, setSafeAreaInsets] = useState<SafeAreaInsets>(() =>
    readSafeAreaInsets(isInstalledDisplay()),
  );

  useLayoutEffect(() => {
    const widthQuery = window.matchMedia(WIDTH_QUERY);
    const heightQuery = window.matchMedia(HEIGHT_QUERY);
    const shortSideQuery = window.matchMedia(SHORT_SIDE_QUERY);
    const standaloneQuery = window.matchMedia(STANDALONE_QUERY);

    const update = () => {
      const nextInstalled = isInstalledDisplay();
      setActive(fitsIpadMiniOrSmaller());
      setInstalled(nextInstalled);
      setSafeAreaInsets(readSafeAreaInsets(nextInstalled));
    };

    update();
    widthQuery.addEventListener("change", update);
    heightQuery.addEventListener("change", update);
    shortSideQuery.addEventListener("change", update);
    standaloneQuery.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      widthQuery.removeEventListener("change", update);
      heightQuery.removeEventListener("change", update);
      shortSideQuery.removeEventListener("change", update);
      standaloneQuery.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return { active, installed, safeAreaInsets };
}
