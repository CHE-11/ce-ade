use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Environment {
    platform: String,
    style: String,
    cutout: bool,
    home_bar: bool,
    installed: bool,
    keyboard: bool,
    top: u32,
    bottom: u32,
    left: u32,
    right: u32,
    top_max: u32,
    bottom_max: u32,
    left_max: u32,
    right_max: u32,
    landscape: bool,
    pixel_ratio: u32,
}

impl Environment {
    fn valid(&self) -> bool {
        matches!(self.platform.as_str(), "ios" | "android" | "tablet")
            && matches!(self.style.as_str(), "none" | "island" | "notch" | "punch")
            && self.cutout == (self.style != "none")
            && (1..=4).contains(&self.pixel_ratio)
            && [(self.top, self.top_max), (self.bottom, self.bottom_max),
                (self.left, self.left_max), (self.right, self.right_max)]
                .into_iter().all(|(value, max)| value <= max && max <= 100 && (self.installed || max == 0))
    }
    fn insets(&self) -> serde_json::Value {
        serde_json::json!({"top": self.top, "bottom": self.bottom, "left": self.left,
            "right": self.right, "topMax": self.top_max, "bottomMax": self.bottom_max,
            "leftMax": self.left_max, "rightMax": self.right_max})
    }
}


#[derive(Deserialize, PartialEq, Clone)]
pub struct Preview {
    width: u32,
    height: u32,
    scale: f64,
    x: f64,
    y: f64,
    environment: Option<Environment>,
}
impl Preview {
    fn valid(&self) -> bool {
        self.environment.as_ref().is_none_or(Environment::valid)
            && (100..=4096).contains(&self.width)
            && (100..=4096).contains(&self.height)
            && (0.001..=1.5).contains(&self.scale)
            && (0.0..=4096.).contains(&self.x)
            && (0.0..=4096.).contains(&self.y)
    }
}
pub fn apply(
    page: &tauri::Webview,
    preview: Option<&Preview>,
    zoom: f64,
    previous: Option<&Preview>,
    script: &mut Option<String>,
) -> Result<(), String> {
    crate::browser::validate_zoom(zoom)?;
    #[cfg(windows)]
    {
        use crate::browser::protocol;
        if let Some(p) = preview {
            if !p.valid() {
                return Err("Invalid preview size".into());
            }
            if previous.is_none() {
                if let Err(error) = normalize_zoom(page, zoom) {
                    let _ = page.set_zoom(zoom);
                    return Err(error);
                }
            }
            let mut params = serde_json::json!({
                "width": p.width, "height": p.height, "deviceScaleFactor": p.environment.as_ref().map_or(0, |e| e.pixel_ratio),
                "mobile": p.environment.is_some(), "scale": p.scale,
            });
            // The optional clip uses display-independent pixels and replaces scale.
            if p.x > 0. || p.y > 0. {
                params["viewport"] = serde_json::json!({
                    "x": p.x, "y": p.y, "width": p.width, "height": p.height, "scale": p.scale
                });
                params["scale"] = serde_json::json!(1);
            }
            if let Err(e) = protocol(
                page,
                "Emulation.setDeviceMetricsOverride",
                params.to_string(),
            ) {
                let _ = page.set_zoom(zoom);
                return Err(e);
            }
        } else {
            let result = protocol(page, "Emulation.clearDeviceMetricsOverride", "{}".into());
            page.set_zoom(zoom).map_err(|e| e.to_string())?;
            result?;
        }
        let old = previous.and_then(|p| p.environment.as_ref());
        let next = preview.and_then(|p| p.environment.as_ref());
        if old != next {
            if let Err(error) = configure(page, next, script) {
                let _ = configure(page, None, script);
                let _ = protocol(page, "Emulation.clearDeviceMetricsOverride", "{}".into());
                let _ = page.set_zoom(zoom);
                return Err(error);
            }
        }
    }
    Ok(())
}

pub(crate) fn refresh(page: &tauri::Webview, preview: &Preview) -> Result<(), String> {
    #[cfg(windows)]
    if let Some(env) = preview.environment.as_ref() {
        let source = overlay(Some(env));
        apply_environment(page, Some(env), &source)?;
    }
    Ok(())
}

#[cfg(windows)]
fn overlay(env: Option<&Environment>) -> String {
    format!("{}({})", include_str!("browser_viewport_overlay.js").trim(), serde_json::json!(env))
}

// Keep one document-start script per page. Plain scrolling and Fit changes
// must not replace the keyboard or disturb a focused input.
#[cfg(windows)]
fn configure(
    page: &tauri::Webview,
    env: Option<&Environment>,
    script: &mut Option<String>,
) -> Result<(), String> {
    use serde_json::{Value, json};
    let call = |method: &'static str, args: Value| {
        crate::browser::protocol(page, method, args.to_string())
    };
    if let Some(id) = script.as_ref() {
        call("Page.removeScriptToEvaluateOnNewDocument", json!({"identifier": id}))?;
        *script = None;
    }
    let source = overlay(env);
    if env.is_some() {
        call("Page.enable", json!({}))?;
        let reply = call("Page.addScriptToEvaluateOnNewDocument", json!({"source": source}))?;
        let response: Value = serde_json::from_str(&reply).map_err(|e| e.to_string())?;
        *script = Some(response["identifier"].as_str().ok_or("Missing preview script identifier")?.into());
    }
    apply_environment(page, env, &source)
}

#[cfg(windows)]
fn apply_environment(page: &tauri::Webview, env: Option<&Environment>, source: &str) -> Result<(), String> {
    use serde_json::{Value, json};
    let call = |method: &'static str, args: Value| {
        crate::browser::protocol(page, method, args.to_string())
    };
    let installed = env.is_some_and(|e| e.installed);
    let features = if installed {
        json!([{"name":"display-mode","value":"standalone"}])
    } else {
        json!([])
    };
    // Safe-area overrides are experimental on older WebView2 runtimes.
    let insets = env.map_or_else(|| json!({}), Environment::insets);
    if let Err(error) = call("Emulation.setSafeAreaInsetsOverride", json!({"insets":insets})) {
        eprintln!("Viewport safe areas unavailable: {error}");
    }
    let media = call("Emulation.setEmulatedMedia", json!({"features":features}));
    let touch = call("Emulation.setTouchEmulationEnabled", json!({"enabled":env.is_some()}));
    let result = call("Runtime.evaluate", json!({"expression":source}))?;
    media?;
    touch?;
    let reply: Value = serde_json::from_str(&result).map_err(|e| e.to_string())?;
    if reply.get("exceptionDetails").is_some() {
        return Err(format!("Viewport overlay failed: {}", reply["exceptionDetails"]["exception"]["description"]));
    }
    Ok(())
}

// WebView2 can acknowledge a zoom request before the renderer has applied it.
// A previous non-default zoom would divide the first emulated CSS viewport.
#[cfg(windows)]
fn normalize_zoom(page: &tauri::Webview, zoom: f64) -> Result<(), String> {
    // WebView2 may ignore a second SetZoomFactor while the first is pending.
    // Let the prior request settle before resetting it. Never poll during drags.
    page.set_zoom(1.).map_err(|e| e.to_string())?;
    if wait_for_zoom(page, 1.)? {
        return Ok(());
    }
    // If the previous request was still pending, WebView2 can report a
    // cached 100% controller value while Chromium uses a different factor.
    // Force a distinct transition and verify the renderer before emulating.
    let intermediate = if zoom > 1. { 0.9 } else { 1.1 };
    page.set_zoom(intermediate).map_err(|e| e.to_string())?;
    wait_for_zoom(page, intermediate)?;
    page.set_zoom(1.).map_err(|e| e.to_string())?;
    if wait_for_zoom(page, 1.)? {
        return Ok(());
    }
    Err("Edge could not reset page zoom. Reset browser zoom and retry.".into())
}

#[cfg(windows)]
fn wait_for_zoom(page: &tauri::Webview, expected: f64) -> Result<bool, String> {
    use crate::browser::protocol;
    for _ in 0..12 {
        let reply = protocol(page, "Page.getLayoutMetrics", "{}".into())?;
        let metrics: serde_json::Value = serde_json::from_str(&reply).map_err(|e| e.to_string())?;
        let factor = metrics["cssVisualViewport"]["zoom"].as_f64().unwrap_or(1.);
        #[cfg(test)]
        eprintln!("Preview zoom requested {expected}, observed {factor}");
        if (factor - expected).abs() < 0.001 {
            return Ok(true);
        }
        std::thread::sleep(std::time::Duration::from_millis(16));
    }
    Ok(false)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mobile_options() {
        let mut data = serde_json::json!({"width":393,"height":852,"scale":1,"x":0,"y":0});
        let original: Preview = serde_json::from_value(data.clone()).unwrap();
        assert!(original.environment.is_none());
        data["environment"] = serde_json::json!({"platform":"ios","style":"island","cutout":true,
            "homeBar":true,"installed":true,"keyboard":true,"top":59,"bottom":34,
            "left":0,"right":0,"pixelRatio":3,"landscape":false,
                "topMax":59,"bottomMax":34,"leftMax":59,"rightMax":59});
        let mut mobile: Preview = serde_json::from_value(data).unwrap();
        assert!(mobile.valid() && original != mobile);
        let env = mobile.environment.as_mut().unwrap();
        assert_eq!(env.insets()["top"],59);
        assert_eq!(env.insets()["leftMax"], 59);
        env.left_max = 101;
        assert!(!env.valid());
        env.left_max = 59;
        env.pixel_ratio = 0;
        assert!(!mobile.valid());
    }
    #[test]
    fn limits() {
        let mut p = Preview {
            width: 390,
            height: 844,
            scale: 0.5,
            x: 0.,
            y: 0.,
            environment: None,
        };
        assert!(p.valid());
        p.scale = f64::NAN;
        assert!(!p.valid());
        p.scale = 1.;
        p.width = 4097;
        assert!(!p.valid());
    }
}
