use serde::{Deserialize, Serialize};
use std::process::Command;
#[cfg(target_os = "macos")]
use objc2::extern_class;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrinterInfo {
    name: String,
    is_default: bool,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PrintSettings {
    copies: u32,
    duplex: String,
    paper: String,
    color: String,
    scale: String,
    range_mode: String,
    range: Option<String>,
}

#[cfg(target_os = "macos")]
fn cups_is_running() -> Result<bool, String> {
    let output = Command::new("launchctl")
        .args(["print", "system/org.cups.cupsd"])
        .output()
        .map_err(|e| format!("无法读取打印服务状态: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_lowercase();
    if stdout.contains("state = running") {
        return Ok(true);
    }
    if stdout.contains("state = not running") {
        return Ok(false);
    }

    let output = Command::new("lpstat")
        .arg("-r")
        .output()
        .map_err(|e| format!("无法读取打印服务状态: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_lowercase();
    let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
    let combined = format!("{} {}", stdout, stderr);
    if combined.contains("scheduler is running") || combined.contains("调度程序正在运行") {
        return Ok(true);
    }
    if combined.contains("scheduler is not running")
        || combined.contains("scheduler not running")
        || combined.contains("调度程序没有运行")
    {
        return Ok(false);
    }

    Ok(false)
}

#[tauri::command]
fn repair_print_system() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if cups_is_running()? {
            return Ok(());
        }

        let script = "do shell script \"launchctl kickstart -k system/org.cups.cupsd\" with administrator privileges";
        let output = Command::new("osascript")
            .args(["-e", script])
            .output()
            .map_err(|e| format!("无法请求启动打印服务: {}", e))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(if detail.is_empty() {
                "启动打印服务失败".to_string()
            } else {
                format!("启动打印服务失败: {}", detail)
            });
        }

        for _ in 0..12 {
            if cups_is_running()? {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }

        Err("已尝试启动 CUPS，但仍未运行。请在系统设置里检查“打印机与扫描仪”，或重启系统后重试。".to_string())
    }

    #[cfg(not(target_os = "macos"))]
    Err("暂不支持该系统的打印服务修复".to_string())
}

#[tauri::command]
fn set_default_printer(printer: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let printer = printer.trim();
        if printer.is_empty() {
            return Err("请选择要设为默认的打印机".to_string());
        }
        if !cups_is_running()? {
            return Err("CUPS 未启动，请先点击“修复打印服务”后再设置默认打印机".to_string());
        }
        let output = Command::new("lpoptions")
            .args(["-d", printer])
            .env("LANG", "C")
            .output()
            .map_err(|e| format!("无法设置默认打印机: {}", e))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "设置默认打印机失败".to_string()
            } else {
                format!("设置默认打印机失败: {}", stderr)
            });
        }
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    Err("暂不支持该系统的默认打印机设置".to_string())
}

#[tauri::command]
fn list_printers() -> Result<Vec<PrinterInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPrintInfo, NSPrinter};

        let default_name = NSPrintInfo::defaultPrinter().map(|p| p.name().to_string());
        let names = NSPrinter::printerNames();
        let printers: Vec<PrinterInfo> = names
            .iter()
            .map(|name| {
                let name = name.to_string();
                let is_default = default_name
                    .as_ref()
                    .map(|def| def == &name)
                    .unwrap_or(false);
                PrinterInfo { name, is_default }
            })
            .collect();

        if printers.is_empty() {
            return Err(
                "未检测到可用打印机。请在系统设置 → 打印机与扫描仪中添加打印机后重试。"
                    .to_string(),
            );
        }

        Ok(printers)
    }

    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(target_os = "windows")]
        {
            let output = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    "Get-Printer | Select-Object Name,Default | ConvertTo-Json",
                ])
                .output()
                .map_err(|e| format!("无法读取打印机列表: {}", e))?;
            if !output.status.success() {
                return Err("无法读取打印机列表".to_string());
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            let value: serde_json::Value = serde_json::from_str(stdout.trim())
                .map_err(|_| "无法解析打印机列表".to_string())?;
            let mut printers = Vec::new();
            let items = if value.is_array() {
                value.as_array().cloned().unwrap_or_default()
            } else {
                vec![value]
            };
            for item in items {
                let name = item
                    .get("Name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let is_default = item
                    .get("Default")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                printers.push(PrinterInfo { name, is_default });
            }
            return Ok(printers);
        }

        #[cfg(not(target_os = "windows"))]
        {
            Err("暂未支持该系统的打印机列表".to_string())
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrintJobState {
    state: String,
}

#[tauri::command]
fn get_print_job_state(job_name: String) -> Result<PrintJobState, String> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("lpstat")
            .args(["-W", "not-completed", "-l", "-o"])
            .env("LANG", "C")
            .output()
            .map_err(|e| format!("无法读取打印队列: {}", e))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut current_name: Option<String> = None;
        let mut current_state: Option<String> = None;

        let check_and_reset = |name: &mut Option<String>, state: &mut Option<String>| {
            if let (Some(job), Some(state_val)) = (name.as_ref(), state.as_ref()) {
                if job == &job_name {
                    return Some(state_val.clone());
                }
            }
            *name = None;
            *state = None;
            None
        };

        for line in stdout.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                if let Some(found) = check_and_reset(&mut current_name, &mut current_state) {
                    return Ok(PrintJobState { state: found });
                }
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix("job-name:") {
                current_name = Some(rest.trim().to_string());
            } else if let Some(rest) = trimmed.strip_prefix("job-state:") {
                current_state = Some(rest.trim().to_string());
            }
        }

        if let Some(found) = check_and_reset(&mut current_name, &mut current_state) {
            return Ok(PrintJobState { state: found });
        }

        return Ok(PrintJobState {
            state: "not_found".to_string(),
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(target_os = "windows")]
        {
            let command = format!(
                "Get-PrintJob -ErrorAction SilentlyContinue | Select-Object DocumentName,JobStatus | ConvertTo-Json"
            );
            let output = Command::new("powershell")
                .args(["-NoProfile", "-Command", &command])
                .output()
                .map_err(|e| format!("无法读取打印队列: {}", e))?;
            if !output.status.success() {
                return Err("无法读取打印队列".to_string());
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.trim().is_empty() {
                return Ok(PrintJobState {
                    state: "not_found".to_string(),
                });
            }
            let value: serde_json::Value =
                serde_json::from_str(stdout.trim()).map_err(|_| "无法解析队列".to_string())?;
            let items = if value.is_array() {
                value.as_array().cloned().unwrap_or_default()
            } else {
                vec![value]
            };
            for item in items {
                let name = item
                    .get("DocumentName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if name == job_name {
                    let state = item
                        .get("JobStatus")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown")
                        .to_lowercase();
                    let mapped = if state.contains("spooling") || state.contains("printing") {
                        "processing"
                    } else if state.contains("paused") {
                        "stopped"
                    } else if state.contains("error") {
                        "aborted"
                    } else {
                        "pending"
                    };
                    return Ok(PrintJobState {
                        state: mapped.to_string(),
                    });
                }
            }
            return Ok(PrintJobState {
                state: "not_found".to_string(),
            });
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = job_name;
            Err("暂未支持该系统的打印状态查询".to_string())
        }
    }
}

#[tauri::command]
fn print_pdf(
    app: tauri::AppHandle,
    path: String,
    printer: String,
    job_name: String,
    settings: PrintSettings,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return print_with_pdfkit(&app, &path, &printer, &job_name, &settings);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = job_name;
        #[cfg(target_os = "windows")]
        {
            return print_with_shell_on_windows(&path, &printer, &settings);
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = (path, printer, settings);
            Err("暂未支持该系统的静默打印".to_string())
        }
    }
}

#[cfg(target_os = "windows")]
fn print_with_shell_on_windows(
    path: &str,
    printer: &str,
    settings: &PrintSettings,
) -> Result<(), String> {
    if settings.range_mode != "all" {
        return Err("Windows 版本暂不支持页码范围".to_string());
    }
    if settings.scale != "fit" {
        return Err("Windows 版本暂不支持缩放策略".to_string());
    }

    let printer_name = resolve_windows_printer_name(printer)?;
    let original_config = get_windows_print_config(&printer_name)?;
    let desired_config = build_windows_print_config(settings);
    if has_windows_print_config_changes(&original_config, &desired_config) {
        set_windows_print_config(&printer_name, &desired_config)?;
    }

    let file_path = ps_quote(path);
    let copies = settings.copies.max(1);
    let printer_arg = ps_quote(&printer_name);
    let command = format!(
        "Start-Process -FilePath {} -Verb PrintTo -ArgumentList {} -WindowStyle Hidden -PassThru | Wait-Process",
        file_path, printer_arg
    );

    let mut print_error: Option<String> = None;
    for _ in 0..copies {
        if let Err(err) = run_powershell(&command).map(|_| ()) {
            print_error = Some(err);
            break;
        }
    }

    if has_windows_print_config_changes(&original_config, &desired_config) {
        let _ = set_windows_print_config(&printer_name, &original_config);
    }

    if let Some(err) = print_error {
        Err(err)
    } else {
        Ok(())
    }
}

#[cfg(target_os = "windows")]
#[derive(Clone, Default)]
struct WindowsPrintConfig {
    color: Option<bool>,
    duplex: Option<String>,
    paper: Option<String>,
}

#[cfg(target_os = "windows")]
fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(target_os = "windows")]
fn run_powershell(command: &str) -> Result<String, String> {
    let output = Command::new("powershell")
        .args(["-NoProfile", "-Command", command])
        .output()
        .map_err(|e| format!("无法执行系统命令: {}", e))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let message = stderr.trim();
        if message.is_empty() {
            Err("Windows 打印失败".to_string())
        } else {
            Err(message.to_string())
        }
    }
}

#[cfg(target_os = "windows")]
fn resolve_windows_printer_name(printer: &str) -> Result<String, String> {
    if !printer.is_empty() {
        return Ok(printer.to_string());
    }
    let command = "Get-Printer | Where-Object { $_.Default } | Select-Object -First 1 -ExpandProperty Name";
    let output = run_powershell(command)?;
    let name = output.trim().to_string();
    if name.is_empty() {
        Err("未找到默认打印机".to_string())
    } else {
        Ok(name)
    }
}

#[cfg(target_os = "windows")]
fn get_windows_print_config(printer: &str) -> Result<WindowsPrintConfig, String> {
    let command = format!(
        "Get-PrintConfiguration -PrinterName {} | ConvertTo-Json -Depth 4",
        ps_quote(printer)
    );
    let output = run_powershell(&command)?;
    let value: serde_json::Value =
        serde_json::from_str(output.trim()).map_err(|_| "无法解析打印配置".to_string())?;
    Ok(WindowsPrintConfig {
        color: value.get("Color").and_then(|v| v.as_bool()),
        duplex: value
            .get("DuplexingMode")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        paper: value
            .get("PaperSize")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

#[cfg(target_os = "windows")]
fn build_windows_print_config(settings: &PrintSettings) -> WindowsPrintConfig {
    let duplex = match settings.duplex.as_str() {
        "single" => Some("OneSided".to_string()),
        "long" => Some("TwoSidedLongEdge".to_string()),
        "short" => Some("TwoSidedShortEdge".to_string()),
        _ => None,
    };
    let color = match settings.color.as_str() {
        "bw" => Some(false),
        "color" => Some(true),
        _ => None,
    };
    let paper = match settings.paper.as_str() {
        "A4" => Some("A4".to_string()),
        "Letter" => Some("Letter".to_string()),
        _ => None,
    };
    WindowsPrintConfig {
        color,
        duplex,
        paper,
    }
}

#[cfg(target_os = "windows")]
fn has_windows_print_config_changes(
    original: &WindowsPrintConfig,
    desired: &WindowsPrintConfig,
) -> bool {
    if let Some(color) = desired.color {
        if original.color != Some(color) {
            return true;
        }
    }
    if let Some(ref duplex) = desired.duplex {
        if original.duplex.as_ref() != Some(duplex) {
            return true;
        }
    }
    if let Some(ref paper) = desired.paper {
        if original.paper.as_ref() != Some(paper) {
            return true;
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn set_windows_print_config(
    printer: &str,
    config: &WindowsPrintConfig,
) -> Result<(), String> {
    let mut parts = Vec::new();
    parts.push(format!("-PrinterName {}", ps_quote(printer)));
    if let Some(color) = config.color {
        let value = if color { "$true" } else { "$false" };
        parts.push(format!("-Color {}", value));
    }
    if let Some(ref duplex) = config.duplex {
        parts.push(format!("-DuplexingMode {}", duplex));
    }
    if let Some(ref paper) = config.paper {
        parts.push(format!("-PaperSize {}", paper));
    }
    if parts.len() == 1 {
        return Ok(());
    }
    let command = format!("Set-PrintConfiguration {}", parts.join(" "));
    run_powershell(&command).map(|_| ())
}

#[cfg(target_os = "macos")]
fn print_with_pdfkit(
    app: &tauri::AppHandle,
    path: &str,
    printer: &str,
    job_name: &str,
    settings: &PrintSettings,
) -> Result<(), String> {
    use objc2::rc::{Allocated, Retained};
    use objc2::{msg_send, ClassType};
    use objc2_app_kit::{NSPrintInfo, NSPrintSpoolJob, NSPrinter};
    use objc2_foundation::{MainThreadMarker, NSCopying, NSString, NSURL};
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel();
    let path = path.to_string();
    let printer = printer.to_string();
    let job_name = job_name.to_string();
    let settings = settings.clone();
    let (pdf_path, temp_files) = resolve_pdf_source(&path)?;
    let _ = app.run_on_main_thread(move || {
        let result: Result<(), String> = (|| unsafe {
            let mtm = MainThreadMarker::new().ok_or("主线程不可用")?;
            let result: Result<(), String> = (|| {
                let url = NSURL::from_file_path(&pdf_path).ok_or("PDF 路径无效")?;
                let alloc: Allocated<PDFDocument> = msg_send![PDFDocument::class(), alloc];
                let url_ref: &NSURL = url.as_ref();
                let doc: Option<Retained<PDFDocument>> = msg_send![alloc, initWithURL: url_ref];
                let doc = doc.ok_or("无法读取 PDF")?;

                let page_count = doc.pageCount() as usize;
                let pages = if settings.range_mode == "custom" {
                    let raw = settings.range.clone().unwrap_or_default();
                    parse_page_range(&raw, page_count)?
                } else {
                    (0..page_count).collect()
                };

                let doc = if pages.len() != page_count {
                    let filtered = PDFDocument::new();
                    for (idx, page_index) in pages.iter().enumerate() {
                        if let Some(page) = doc.pageAtIndex(*page_index) {
                            filtered.insertPage_atIndex(&page, idx);
                        }
                    }
                    filtered
                } else {
                    doc
                };
                let doc = if settings.color == "bw" {
                    apply_quartz_grayscale_filter(doc)
                } else {
                    doc
                };

                let print_info = NSPrintInfo::sharedPrintInfo().copy();
                print_info.setJobDisposition(&NSPrintSpoolJob);
                if !printer.is_empty() {
                    let printer_name = NSString::from_str(&printer);
                    let ns_printer =
                        NSPrinter::printerWithName(&printer_name).ok_or("指定打印机不可用")?;
                    print_info.setPrinter(&ns_printer);
                }

                let copies = settings.copies.max(1);
                let settings_for_driver = if copies > 1 {
                    let mut adjusted = settings.clone();
                    adjusted.copies = 1;
                    adjusted
                } else {
                    settings.clone()
                };
                apply_print_settings(&print_info, &settings_for_driver, Some(&job_name))?;

                let scaling = match settings.scale.as_str() {
                    "actual" => PDFPrintScalingMode::PageScaleNone,
                    "shrink" => PDFPrintScalingMode::PageScaleDownToFit,
                    _ => PDFPrintScalingMode::PageScaleToFit,
                };
                for _ in 0..copies {
                    let operation = doc
                        .printOperationForPrintInfo_scalingMode_autoRotate(
                            Some(&print_info),
                            scaling,
                            true,
                            mtm,
                        )
                        .ok_or("无法创建打印任务")?;
                    operation.setShowsPrintPanel(false);
                    operation.setShowsProgressPanel(false);
                    if !operation.runOperation() {
                        return Err("打印失败".to_string());
                    }
                }
                Ok(())
            })();
            cleanup_temp_files(temp_files);
            result
        })();
        let _ = tx.send(result);
    });
    rx.recv().map_err(|_| "打印失败".to_string())?
}

#[cfg(target_os = "macos")]
fn resolve_pdf_source(path: &str) -> Result<(String, Vec<std::path::PathBuf>), String> {
    let lower = path.to_lowercase();
    if lower.ends_with(".pdf") {
        return Ok((path.to_string(), Vec::new()));
    }

    let temp_dir = std::env::temp_dir();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let base_name = format!("pdf_printer_{}", stamp);

    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") || lower.ends_with(".png") {
        let out = temp_dir.join(format!("{}.pdf", base_name));
        convert_image_to_pdf(path, &out)?;
        return Ok((out.to_string_lossy().to_string(), vec![out]));
    }

    Err("不支持的文件格式".to_string())
}

#[cfg(target_os = "macos")]
fn convert_image_to_pdf(input: &str, output: &std::path::Path) -> Result<(), String> {
    let output_str = output.to_string_lossy().to_string();
    let status = Command::new("sips")
        .args(["-s", "format", "pdf", input, "--out", &output_str])
        .status()
        .map_err(|e| format!("无法转换图片: {}", e))?;
    if status.success() {
        Ok(())
    } else {
        Err("图片转换失败".to_string())
    }
}


#[cfg(target_os = "macos")]
fn cleanup_temp_files(paths: Vec<std::path::PathBuf>) {
    for path in paths {
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }
}

#[cfg(target_os = "macos")]
extern_class!(
    #[unsafe(super(objc2_foundation::NSObject))]
    #[name = "QuartzFilter"]
    struct QuartzFilter;
);

#[cfg(target_os = "macos")]
fn apply_quartz_grayscale_filter(
    doc: objc2::rc::Retained<objc2_pdf_kit::PDFDocument>,
) -> objc2::rc::Retained<objc2_pdf_kit::PDFDocument> {
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::ClassType;
    use objc2_foundation::{NSData, NSDictionary, NSString};
    use std::path::Path;

    let filter_paths = [
        "/System/Library/Filters/Black & White.qfilter",
        "/System/Library/Filters/Gray Tone.qfilter",
    ];

    let filter: Option<Retained<QuartzFilter>> = filter_paths.iter().find_map(|path| {
        if !Path::new(path).exists() {
            return None;
        }
        let url = objc2_foundation::NSURL::from_file_path(path)?;
        let url_ref: &objc2_foundation::NSURL = url.as_ref();
        unsafe { objc2::msg_send![QuartzFilter::class(), quartzFilterWithURL: url_ref] }
    });

    let filter: Retained<QuartzFilter> = match filter {
        Some(filter) => filter,
        None => return doc,
    };

    let key = NSString::from_str("QuartzFilter");
    let key_ref = ProtocolObject::<dyn objc2_foundation::NSCopying>::from_ref::<NSString>(
        key.as_ref(),
    );
    let filter_obj: &AnyObject = filter.as_ref();
    let options: Retained<NSDictionary<AnyObject, AnyObject>> =
        unsafe { NSDictionary::dictionaryWithObject_forKey(filter_obj, key_ref) };

    let data: Option<Retained<NSData>> =
        unsafe { doc.dataRepresentationWithOptions(options.as_ref()) };
    let data: Retained<NSData> = match data {
        Some(data) => data,
        None => return doc,
    };
    let alloc: Allocated<objc2_pdf_kit::PDFDocument> =
        unsafe { objc2::msg_send![objc2_pdf_kit::PDFDocument::class(), alloc] };
    let data_ref: &NSData = data.as_ref();
    let filtered: Option<Retained<objc2_pdf_kit::PDFDocument>> =
        unsafe { objc2::msg_send![alloc, initWithData: data_ref] };
    filtered.unwrap_or(doc)
}

#[cfg(target_os = "macos")]
fn apply_print_settings(
    print_info: &objc2_app_kit::NSPrintInfo,
    settings: &PrintSettings,
    job_name: Option<&str>,
) -> Result<(), String> {
    use objc2_app_kit::{NSPrinterPaperName, NSPrintCopies};
    use objc2_foundation::{NSNumber, NSSize, NSString};
    use objc2::runtime::ProtocolObject;
    use objc2_foundation::NSCopying;

    let paper = settings.paper.to_lowercase();
    if paper.contains("a4") {
        let size = NSSize::new(595.0, 842.0);
        print_info.setPaperSize(size);
        let paper_name = NSPrinterPaperName::from_str("iso-a4");
        print_info.setPaperName(Some(&paper_name));
    } else if paper.contains("letter") {
        let size = NSSize::new(612.0, 792.0);
        print_info.setPaperSize(size);
        let paper_name = NSPrinterPaperName::from_str("na-letter");
        print_info.setPaperName(Some(&paper_name));
    }

    let copies_value = NSNumber::numberWithUnsignedInt(settings.copies.max(1));
    unsafe {
        let settings_ptr = print_info.PMPrintSettings().as_ptr();
        let _ = PMSetCopies(settings_ptr, settings.copies.max(1), false);
        let _ = if settings.duplex == "double" {
            PMSetDuplex(settings_ptr, PM_DUPLEX_NO_TUMBLE)
        } else {
            PMSetDuplex(settings_ptr, PM_DUPLEX_NONE)
        };
        if let Some(job_name) = job_name {
            let name = NSString::from_str(job_name);
            let _ = PMPrintSettingsSetJobName(settings_ptr, name.as_ref());
        }
    }

    let info_dict = unsafe { print_info.dictionary() };
    let copies_key = unsafe {
        ProtocolObject::<dyn NSCopying>::from_ref::<NSString>(NSPrintCopies.as_ref())
    };
    unsafe {
        info_dict.setObject_forKey(&copies_value, copies_key);
    }

    let print_settings = unsafe { print_info.printSettings() };
    let key = NSString::from_str("com.apple.print.PrintSettings.PMColorSpaceModel");
    let key_ref = ProtocolObject::<dyn NSCopying>::from_ref::<NSString>(key.as_ref());
    let value = if settings.color == "bw" {
        NSNumber::numberWithUnsignedInt(1)
    } else {
        NSNumber::numberWithUnsignedInt(2)
    };
    unsafe {
        print_settings.setObject_forKey(&value, key_ref);
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn parse_page_range(input: &str, total: usize) -> Result<Vec<usize>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok((0..total).collect());
    }
    let mut pages = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((start, end)) = token.split_once('-') {
            let start = start.trim().parse::<usize>().map_err(|_| "页码格式错误")?;
            let end = end.trim().parse::<usize>().map_err(|_| "页码格式错误")?;
            let (from, to) = if start <= end { (start, end) } else { (end, start) };
            for page in from..=to {
                if page == 0 || page > total {
                    continue;
                }
                pages.push(page - 1);
            }
        } else {
            let page = token.parse::<usize>().map_err(|_| "页码格式错误")?;
            if page == 0 || page > total {
                continue;
            }
            pages.push(page - 1);
        }
    }
    if pages.is_empty() {
        return Err("页码范围为空".to_string());
    }
    pages.sort_unstable();
    pages.dedup();
    Ok(pages)
}

#[cfg(target_os = "macos")]
type PMPrintSettings = *mut std::ffi::c_void;

#[cfg(target_os = "macos")]
const PM_DUPLEX_NONE: u32 = 0x0001;
#[cfg(target_os = "macos")]
const PM_DUPLEX_NO_TUMBLE: u32 = 0x0002;

#[cfg(target_os = "macos")]
extern "C" {
    fn PMSetCopies(print_settings: PMPrintSettings, copies: u32, lock: bool) -> i32;
    fn PMSetDuplex(print_settings: PMPrintSettings, duplex: u32) -> i32;
    fn PMPrintSettingsSetJobName(
        print_settings: PMPrintSettings,
        name: *const objc2_foundation::NSString,
    ) -> i32;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_printers,
            repair_print_system,
            set_default_printer,
            print_pdf,
            get_print_job_state
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
