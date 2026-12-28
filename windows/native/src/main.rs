// One UTF-8 JSON request per process. UI Automation providers can hang, so the
// caller enforces a deadline outside the COM apartment.
use serde::Deserialize;
use serde_json::json;

#[cfg(windows)]
mod ax;
mod library;
#[cfg(windows)]
mod vault;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    action: String,
    window_id: String,
    app: String,
    exclude_pids: Vec<i32>,
    exclude_titles: Vec<String>,
    screens: Vec<Screen>,
}

#[derive(Deserialize)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Deserialize)]
struct Screen {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: f64,
    origin: Point,
}

#[cfg(any(windows, test))]
impl Request {
    // UIA returns physical pixels, Electron uses per-monitor logical coordinates.
    // Only expose controls whose centre lies on a display selected by the owner.
    fn position(
        &self,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    ) -> Option<(i32, i32, i32, i32)> {
        if left >= right || top >= bottom {
            return None;
        }
        let (cx, cy) = (left.midpoint(right), top.midpoint(bottom));
        for s in &self.screens {
            if s.scale <= 0.0 {
                continue;
            }
            let x = ((f64::from(cx) - f64::from(s.origin.x)) / s.scale).floor() as i32;
            let y = ((f64::from(cy) - f64::from(s.origin.y)) / s.scale).floor() as i32;
            if (0..s.width).contains(&x) && (0..s.height).contains(&y) {
                let w = (f64::from(right.abs_diff(left)) / s.scale).round() as i32;
                let h = (f64::from(bottom.abs_diff(top)) / s.scale).round() as i32;
                return Some((s.x + x, s.y + y, w.max(1), h.max(1)));
            }
        }
        None
    }
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--scan") {
        if library::run().is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(windows)]
    if let Some(mode) = std::env::args().nth(1) {
        if mode == "--protect" || mode == "--unprotect" {
            if vault::pipe(mode == "--unprotect").is_err() {
                std::process::exit(1);
            }
            return;
        }
    }
    let req: Result<Request, _> = serde_json::from_reader(std::io::stdin().lock());
    #[cfg(windows)]
    if let Ok(request) = req {
        let response = ax::run(&request).unwrap_or_else(
            |_| json!({"ok":false,"error":"Windows accessibility is unavailable."}),
        );
        println!("{response}");
        return;
    }
    #[cfg(not(windows))]
    let _ = req;
    println!(
        "{}",
        json!({"ok":false,"error":"Expected a Windows accessibility request."})
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selected_display_only() {
        let r: Request = serde_json::from_value(json!({
            "windowId":"3656", "excludePids":[12],
            "screens":[{"x":-1280,"y":0,"width":1280,"height":720,
                        "origin":{"x":-1920,"y":0},"scale":1.5}]
        }))
        .unwrap();
        assert_eq!(r.window_id, "3656");
        assert_eq!(r.exclude_pids, [12]);
        assert_eq!(
            r.position(-1920, 0, -1620, 150),
            Some((-1180, 50, 200, 100))
        );
        assert_eq!(r.position(-1, 0, 1, 10), None);
        assert_eq!(r.position(-1, 5, -1, 12), None);
        assert_eq!(r.position(-100, 1080, -10, 1090), None);
        assert_eq!(Request::default().position(0, 0, 100, 100), None);
    }
}
