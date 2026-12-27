//! A bounded, read-only view of Windows UI Automation, plus window activation.
//! Deliberately never query ValuePattern, TextPattern or password contents.
use super::Request;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use windows::{
    core::Result,
    Win32::{
        System::Com::*,
        UI::{Accessibility::*, HiDpi::*, WindowsAndMessaging::*},
    },
};

type Element = IUIAutomationElement;
type Walker = IUIAutomationTreeWalker;

pub fn run(req: &Request) -> Result<Value> {
    // All interfaces stay on this thread and drop before CoUninitialize.
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let result = query(req);
        CoUninitialize();
        result
    }
}

unsafe fn position(req: &Request, el: &Element) -> Option<(i32, i32, i32, i32)> {
    let b = el.CurrentBoundingRectangle().ok()?;
    req.position(b.left, b.top, b.right, b.bottom)
}

unsafe fn label(el: &Element) -> Option<String> {
    Some(
        el.CurrentName()
            .ok()?
            .to_string()
            .chars()
            .take(240)
            .collect(),
    )
}

unsafe fn control(req: &Request, el: &Element) -> Option<Value> {
    let (x, y, _, _) = position(req, el)?;
    if el.CurrentIsOffscreen().ok()?.as_bool()
        || req.exclude_pids.contains(&el.CurrentProcessId().ok()?)
    {
        return None;
    }
    if el.CurrentIsPassword().ok()?.as_bool() {
        return Some(json!({"type":"Edit","name":"","password":true,"x":x,"y":y}));
    }
    let id = el.CurrentControlType().ok()?;
    #[allow(non_upper_case_globals)]
    let kind = match id {
        UIA_ButtonControlTypeId => "Button",
        UIA_EditControlTypeId => "Edit",
        UIA_ComboBoxControlTypeId => "ComboBox",
        UIA_CheckBoxControlTypeId => "CheckBox",
        UIA_DocumentControlTypeId => "Document",
        UIA_HyperlinkControlTypeId => "Link",
        UIA_TabItemControlTypeId => "Tab",
        UIA_RadioButtonControlTypeId => "RadioButton",
        UIA_MenuItemControlTypeId => "MenuItem",
        UIA_TextControlTypeId => "Text",
        UIA_ListItemControlTypeId => "ListItem",
        UIA_TreeItemControlTypeId => "TreeItem",
        _ => "Control",
    };
    Some(json!({"type":kind,"name":label(el)?,"password":false,"x":x,"y":y}))
}

struct Tree<'a> {
    req: &'a Request,
    walker: &'a Walker,
    remaining: usize,
    deadline: Instant,
    password: bool,
    elements: Vec<Value>,
    text: Vec<Value>,
}

impl Tree<'_> {
    unsafe fn walk(&mut self, parent: &Element, depth: u8) {
        if depth == 0 || self.remaining == 0 {
            return;
        }
        let mut child = self.walker.GetFirstChildElement(parent);
        while let Ok(el) = child {
            if self.remaining == 0 || Instant::now() >= self.deadline {
                break;
            }
            self.remaining -= 1;
            child = self.walker.GetNextSiblingElement(&el);
            // Transparent layout containers often have no bounds. Traverse them,
            // but skip a whole subtree if password status can't be established.
            let Ok(protected) = el.CurrentIsPassword() else {
                continue;
            };
            if let Some(c) = control(self.req, &el) {
                if c["password"] == true {
                    self.password = true;
                } else if c["type"] == "Text" {
                    if c["name"] != "" {
                        self.text.push(c["name"].clone());
                    }
                } else if c["name"] != "" || c["type"] != "Control" {
                    self.elements.push(c);
                }
            }
            if !protected.as_bool() {
                self.walk(&el, depth - 1);
            }
        }
    }
}

unsafe fn query(req: &Request) -> Result<Value> {
    let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
    let root = uia.GetRootElement()?;
    match req.action.as_str() {
        "status" => return Ok(json!({"ok":true})),
        "focused" => {
            let focused = uia
                .GetFocusedElement()
                .ok()
                .and_then(|el| control(req, &el));
            return Ok(json!({"ok":focused.is_some(),"focused":focused}));
        }
        "windows" | "elements" | "focus" => (),
        _ => return Ok(json!({"ok":false,"error":"Unsupported accessibility action."})),
    }
    let walker = uia.ControlViewWalker()?;
    let active = GetForegroundWindow();
    let mut top = walker.GetFirstChildElement(&root);
    let mut windows = Vec::new();
    let mut target = None;
    let wanted = req.app.to_lowercase();
    for _ in 0..192 {
        let Ok(el) = top else { break };
        top = walker.GetNextSiblingElement(&el);
        let Ok(hwnd) = el.CurrentNativeWindowHandle() else {
            continue;
        };
        if hwnd.0.is_null() || IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            continue;
        }
        let id = (hwnd.0 as usize).to_string();
        if !req.window_id.is_empty() && id != req.window_id {
            continue;
        }
        let Some((cx, cy, w, h)) = position(req, &el) else {
            continue;
        };
        let Ok(pid) = el.CurrentProcessId() else {
            continue;
        };
        if req.exclude_pids.contains(&pid)
            || !matches!(el.CurrentIsPassword(), Ok(v) if !v.as_bool())
        {
            continue;
        }
        let Some(title) = label(&el) else { continue };
        if title.trim().is_empty() || req.exclude_titles.contains(&title) {
            continue;
        }
        let class = el.CurrentClassName().unwrap_or_default().to_string();
        if matches!(
            class.as_str(),
            "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Progman" | "WorkerW"
        ) {
            continue;
        }
        if req.window_id.is_empty()
            && !wanted.is_empty()
            && !format!("{title} {class}").to_lowercase().contains(&wanted)
        {
            continue;
        }
        let win = json!({"id":id,"title":title,"app":class,"class":class,
            "x":cx-w/2,"y":cy-h/2,"width":w,"height":h,"active":hwnd==active});
        if req.action == "windows" {
            windows.push(win);
        } else if req.action == "focus" && !req.window_id.is_empty() {
            let ok = hwnd == active
                || (SetForegroundWindow(hwnd).as_bool() && GetForegroundWindow() == hwnd);
            return Ok(json!({"ok":ok}));
        } else if target.is_none() || hwnd == active {
            target = Some((el, win));
            if hwnd == active || !req.window_id.is_empty() {
                break;
            }
        }
    }
    if req.action == "windows" {
        return Ok(json!({"ok":true,"windows":windows}));
    }
    let Some((el, win)) = target.filter(|_| req.action == "elements") else {
        return Ok(json!({"ok":false,"error":"No matching window on the selected displays."}));
    };
    let mut tree = Tree {
        req,
        walker: &walker,
        remaining: 600,
        deadline: Instant::now() + Duration::from_secs(4),
        password: false,
        elements: Vec::new(),
        text: Vec::new(),
    };
    tree.walk(&el, 24);
    Ok(
        json!({"ok":true,"window":win,"elements":tree.elements,"password":tree.password,"text":tree.text,"accessibility":true}),
    )
}
