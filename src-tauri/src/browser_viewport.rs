use serde::Deserialize;

#[derive(Deserialize, PartialEq, Clone)]
pub struct Preview {
    width: u32,
    height: u32,
    scale: f64,
    x: f64,
    y: f64,
}
impl Preview {
    fn valid(&self) -> bool {
        (100..=4096).contains(&self.width)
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
    entering: bool,
) -> Result<(), String> {
    crate::browser::validate_zoom(zoom)?;
    #[cfg(windows)]
    {
        use crate::browser::protocol;
        if let Some(p) = preview {
            if !p.valid() {
                return Err("Invalid preview size".into());
            }
            if entering {
                if let Err(error) = normalize_zoom(page, zoom) {
                    let _ = page.set_zoom(zoom);
                    return Err(error);
                }
            }
            let mut params = serde_json::json!({
                "width": p.width, "height": p.height, "deviceScaleFactor": 0,
                "mobile": false, "scale": p.scale,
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
    fn limits() {
        let mut p = Preview {
            width: 390,
            height: 844,
            scale: 0.5,
            x: 0.,
            y: 0.,
        };
        assert!(p.valid());
        p.scale = f64::NAN;
        assert!(!p.valid());
        p.scale = 1.;
        p.width = 4097;
        assert!(!p.valid());
    }
}
