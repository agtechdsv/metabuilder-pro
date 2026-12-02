use tauri::{Emitter, Manager, State, command};
use tauri_plugin_opener::OpenerExt;
use std::sync::Mutex;
use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::CommandChild;
#[cfg(all(debug_assertions, windows))]
use tauri_plugin_deep_link::DeepLinkExt;

use portable_pty::{CommandBuilder, NativePtySystem, PtySize, PtySystem, MasterPty};
use std::io::{Read, Write};
use std::str::FromStr;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIconBuilder, MouseButton, MouseButtonState, TrayIconEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

struct CliState {
    child: Mutex<Option<CommandChild>>,
    dev_pid: Mutex<Option<u32>>,
}

// ── Servidores de teste (Next.js) da IDE Local: um por aba de projeto + pasta ──
// A chave é a mesma da sessão da aba (tipo:id:pasta). A porta é escolhida aqui (a primeira livre a partir da 3000) e fica ligada à sessão:
// Stop e Browser leem a porta da sessão, e fechar a aba (ou a IDE) encerra a árvore de processos dela. Nada aqui mata "pela porta".
struct DevSession {
    pid: u32,
    port: u16,
    child: Option<CommandChild>,
}

struct DevServers {
    sessions: Mutex<std::collections::HashMap<String, DevSession>>,
    /// a varredura de processos órfãos roda uma vez por abertura do app (sessões ainda vazias)
    swept: std::sync::atomic::AtomicBool,
}

#[derive(Clone, serde::Serialize)]
struct DevLog {
    key: String,
    text: String,
    error: bool,
}

#[derive(Clone, serde::Serialize)]
struct DevExit {
    key: String,
    code: Option<i32>,
}

#[derive(Clone, serde::Serialize)]
struct DevPort {
    key: String,
    port: u16,
}

#[derive(serde::Serialize)]
struct DevOrphan {
    pid: u32,
    folder: String,
}

#[derive(serde::Serialize)]
struct DevInfo {
    key: String,
    port: u16,
}

/// A porta está livre para o servidor? (nenhum outro processo escuta nela, em IPv4 ou IPv6)
fn port_is_free(port: u16) -> bool {
    use std::io::ErrorKind;
    use std::net::TcpListener;
    let taken = |r: std::io::Result<TcpListener>| {
        matches!(r, Err(ref e) if e.kind() == ErrorKind::AddrInUse || e.kind() == ErrorKind::PermissionDenied)
    };
    !(taken(TcpListener::bind(("127.0.0.1", port))) || taken(TcpListener::bind(("0.0.0.0", port))) || taken(TcpListener::bind(("::", port))))
}

/// Encerra o processo e todos os filhos dele (o npm abre node dentro de node).
fn kill_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).output();
    }
}

fn stop_session(session: DevSession) {
    kill_tree(session.pid);
    if let Some(child) = session.child {
        let _ = child.kill();
    }
}

/// Porta lida de uma linha do Next ("- Local:  http://localhost:3001"), para corrigir a porta guardada se o `package.json` do projeto fixar outra.
fn port_from_log(line: &str) -> Option<u16> {
    if !line.contains("Local:") {
        return None;
    }
    let rest = &line[line.find("localhost:")? + "localhost:".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

#[command]
fn dev_server_start(
    app: tauri::AppHandle,
    state: State<'_, DevServers>,
    key: String,
    project_path: String,
    fixed_port: Option<u16>,
) -> Result<u16, String> {
    let mut sessions = state.sessions.lock().unwrap();
    if let Some(s) = sessions.get(&key) {
        return Ok(s.port);
    }
    let used: Vec<u16> = sessions.values().map(|s| s.port).collect();
    let port = match fixed_port {
        Some(p) => {
            if used.contains(&p) || !port_is_free(p) {
                return Err(format!("PORT_BUSY:{}", p));
            }
            p
        }
        None => (3000u16..3100)
            .find(|p| !used.contains(p) && port_is_free(*p))
            .ok_or_else(|| "NO_FREE_PORT".to_string())?,
    };

    let script = format!(
        "set \"DATABASE_URL=\" && set \"NEXT_PUBLIC_SUPABASE_URL=\" && set \"SUPABASE_SERVICE_ROLE_KEY=\" && set \"PORT={}\" && npm run dev",
        port
    );
    let mut command = app.shell().command("cmd").args(vec!["/c".to_string(), script]).current_dir(&project_path);
    if let Ok(home) = app.path().home_dir() {
        let node_path = home.join(".metabuilder").join("node20");
        if node_path.exists() {
            let current_path = std::env::var("PATH").unwrap_or_default();
            command = command.env("PATH", format!("{};{}", node_path.to_string_lossy(), current_path));
        }
    }
    let (mut rx, child) = command.spawn().map_err(|e| e.to_string())?;
    let pid = child.pid();
    sessions.insert(key.clone(), DevSession { pid, port, child: Some(child) });
    drop(sessions);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    if let Some(real) = port_from_log(&text) {
                        let st = app_handle.state::<DevServers>();
                        let mut map = st.sessions.lock().unwrap();
                        if let Some(s) = map.get_mut(&key) {
                            if s.pid == pid && s.port != real {
                                s.port = real;
                                let _ = app_handle.emit("dev-server-port", DevPort { key: key.clone(), port: real });
                            }
                        }
                    }
                    let _ = app_handle.emit("dev-server-log", DevLog { key: key.clone(), text, error: false });
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    let _ = app_handle.emit("dev-server-log", DevLog { key: key.clone(), text, error: true });
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    {
                        // só limpa se a sessão ainda for esta (um Start novo na mesma chave não é apagado)
                        let st = app_handle.state::<DevServers>();
                        let mut map = st.sessions.lock().unwrap();
                        if map.get(&key).map(|s| s.pid == pid).unwrap_or(false) {
                            map.remove(&key);
                        }
                    }
                    let _ = app_handle.emit("dev-server-exit", DevExit { key: key.clone(), code: payload.code });
                }
                _ => {}
            }
        }
    });

    Ok(port)
}

#[command]
fn dev_server_stop(state: State<'_, DevServers>, key: String) -> Result<bool, String> {
    let session = state.sessions.lock().unwrap().remove(&key);
    match session {
        Some(s) => {
            stop_session(s);
            Ok(true)
        }
        None => Ok(false),
    }
}

#[command]
fn dev_server_stop_all(state: State<'_, DevServers>) -> Result<u32, String> {
    let all: Vec<DevSession> = state.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
    let n = all.len() as u32;
    for s in all {
        stop_session(s);
    }
    Ok(n)
}

#[command]
fn dev_server_list(state: State<'_, DevServers>) -> Vec<DevInfo> {
    state.sessions.lock().unwrap().iter().map(|(k, s)| DevInfo { key: k.clone(), port: s.port }).collect()
}

/// Processos `next` de projetos do MetaBuilder (pasta AGTech\MetaBuilderPRO) que ficaram vivos de uma execução anterior (queda ou fechamento forçado).
#[cfg(target_os = "windows")]
fn scan_orphans() -> Vec<DevOrphan> {
    use std::process::Command;
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let script = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*\\AGTech\\MetaBuilderPRO\\*' -and $_.CommandLine -like '*next*' } | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }";
    let out = match Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(o) => o,
        Err(_) => return vec![],
    };
    let marker = "MetaBuilderPRO\\";
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (pid, cmd) = l.split_once('|')?;
            let pid: u32 = pid.trim().parse().ok()?;
            let at = cmd.find(marker)? + marker.len();
            let folder: String = cmd[at..].chars().take_while(|c| *c != '\\' && *c != '"').collect();
            if folder.is_empty() { None } else { Some(DevOrphan { pid, folder }) }
        })
        .collect()
}

#[cfg(not(target_os = "windows"))]
fn scan_orphans() -> Vec<DevOrphan> {
    vec![]
}

/// Primeira chamada depois de abrir o app: lista os servidores de teste que sobraram. Nas seguintes devolve vazio (não confunde com servidores desta execução).
#[command]
fn dev_server_orphans(state: State<'_, DevServers>) -> Vec<DevOrphan> {
    if state.swept.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return vec![];
    }
    scan_orphans()
}

/// Encerra os órfãos (só os que a varredura de agora confirma; um pid qualquer vindo da tela é ignorado).
#[command]
fn dev_server_kill_orphans(pids: Vec<u32>) -> u32 {
    let now = scan_orphans();
    let mut n = 0;
    for o in now {
        if pids.contains(&o.pid) {
            kill_tree(o.pid);
            n += 1;
        }
    }
    n
}


// ── Spring Boot state (separado do CliState — nunca compartilhar) ──
struct SpringState {
    child: Mutex<Option<CommandChild>>,
    spring_pid: Mutex<Option<u32>>,
}

#[derive(serde::Deserialize)]
struct WorkspaceInfo {
    name: String,
    slug: String,
}

struct TrayState {
    show_i: tauri::menu::MenuItem<tauri::Wry>,
    hide_i: tauri::menu::MenuItem<tauri::Wry>,
    quit_i: tauri::menu::MenuItem<tauri::Wry>,
    new_ws_i: tauri::menu::MenuItem<tauri::Wry>,
    new_proj_i: tauri::menu::MenuItem<tauri::Wry>,
    sync_byoc_i: tauri::menu::MenuItem<tauri::Wry>,
    start_tunnel_i: tauri::menu::MenuItem<tauri::Wry>,
    stop_tunnel_i: tauri::menu::MenuItem<tauri::Wry>,
    // Workspaces armazenados para reconstruir submenu
    workspaces: Mutex<Vec<WorkspaceInfo>>,
    // Controle de estado para enable/disable
    is_admin: Mutex<bool>,
    tunnel_active: Mutex<bool>,
}

struct PtyState {
    pty_master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    pty_writer: Mutex<Option<Box<dyn Write + Send>>>,
}

#[command]
fn open_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(path.replace("/", "\\"))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let cmd = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        std::process::Command::new(cmd)
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[command]
fn startcli(app: tauri::AppHandle, state: State<'_, CliState>, mode: Option<i32>, config_path: Option<String>, lang: Option<String>) -> Result<String, String> {
    let mut child_guard = state.child.lock().unwrap();
    if child_guard.is_some() {
        return Ok("Já está rodando".to_string());
    }

    let mut args = vec!["--headless".to_string()];
    if let Some(m) = mode {
        if m == 3 {
            args.push("--action=sync".to_string());
        } else {
            args.push("--action=tunnel".to_string());
        }
    } else {
        args.push("--action=tunnel".to_string());
    }

    if let Some(cfg) = config_path {
        args.push(format!("--config={}", cfg));
    }

    if let Ok(local_data_dir) = app.path().app_local_data_dir() {
        let logs_dir = local_data_dir.join("logs");
        if let Some(logs_str) = logs_dir.to_str() {
            args.push(format!("--log-dir={}", logs_str));
        }
    }

    let active_lang = lang.unwrap_or_else(|| read_saved_language());
    args.push(format!("--lang={}", active_lang));

    let sidecar_command = app.shell().sidecar("cli").unwrap().args(args);
    let (mut rx, child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    *child_guard = Some(child);

    let app_handle = app.clone();
    
    let log_file_path = if let Ok(dir) = app.path().app_local_data_dir() {
        let logs_dir = dir.join("logs");
        let _ = std::fs::create_dir_all(&logs_dir);
        Some(logs_dir.join("tunnel.log"))
    } else {
        None
    };

    tauri::async_runtime::spawn(async move {
        if let Some(path) = &log_file_path {
            let _ = std::fs::write(path, ""); // Limpa o log antigo a cada novo start
        }
        
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let log_line = String::from_utf8_lossy(&line).to_string();
                    println!("[CLI] {}", log_line);
                    let _ = app_handle.emit("tunnel-log", &log_line);
                    if let Some(path) = &log_file_path {
                        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                            let _ = writeln!(file, "{}", log_line);
                        }
                    }
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let log_line = String::from_utf8_lossy(&line).to_string();
                    eprintln!("[CLI ERROR] {}", log_line);
                    let err_line = format!("[ERROR] {}", log_line);
                    let _ = app_handle.emit("tunnel-log", &err_line);
                    if let Some(path) = &log_file_path {
                        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                            let _ = writeln!(file, "{}", err_line);
                        }
                    }
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let term_msg = format!("[CLI] Encerrado com código {:?}", payload.code);
                    println!("{}", term_msg);
                    let _ = app_handle.emit("tunnel-log", &term_msg);
                    if let Some(path) = &log_file_path {
                        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                            let _ = writeln!(file, "{}", term_msg);
                        }
                    }
                    let state = app_handle.state::<CliState>();
                    let mut child_guard = state.child.lock().unwrap();
                    *child_guard = None;
                }
                _ => {}
            }
        }
    });

    Ok("Iniciado com sucesso".to_string())
}

fn kill_dev_process_tree(state: &CliState) {
    let mut pid_guard = state.dev_pid.lock().unwrap();
    if let Some(pid) = pid_guard.take() {
        #[cfg(target_os = "windows")]
        {
            use std::process::Command;
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &pid.to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        #[cfg(not(target_os = "windows"))]
        {
            use std::process::Command;
            let _ = Command::new("kill")
                .args(["-9", &pid.to_string()])
                .output();
        }
    }

    let mut child_guard = state.child.lock().unwrap();
    if let Some(child) = child_guard.take() {
        let _ = child.kill();
    }

    // (antes também matava quem escutasse na porta 3000: derrubava até o CLI do dev. Os servidores de teste são encerrados por sessão: dev_server_stop*)
}

#[command]
fn stopcli(state: State<'_, CliState>) -> Result<String, String> {
    kill_dev_process_tree(&state);
    Ok("Parado com sucesso".to_string())
}

#[command]
fn start_nextjs_dev(app: tauri::AppHandle, state: State<'_, CliState>, project_path: String) -> Result<String, String> {
    let mut child_guard = state.child.lock().unwrap();
    if child_guard.is_some() {
        return Ok("Já está rodando".to_string());
    }

    let mut sidecar_command = app.shell().command("cmd")
        .args(vec!["/c", "set \"DATABASE_URL=\" && set \"NEXT_PUBLIC_SUPABASE_URL=\" && set \"SUPABASE_SERVICE_ROLE_KEY=\" && call npm install && npm run dev"])
        .current_dir(&project_path);

    // Injetar o Portable Node.js se existir na máquina do cliente
    if let Ok(home) = app.path().home_dir() {
        let node_path = home.join(".metabuilder").join("node20");
        if node_path.exists() {
            let current_path = std::env::var("PATH").unwrap_or_default();
            let new_path = format!("{};{}", node_path.to_string_lossy(), current_path);
            sidecar_command = sidecar_command.env("PATH", new_path);
        }
    }

    let (mut rx, child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    // Store the PID so we can kill the entire process tree later with taskkill
    {
        let mut pid_guard = state.dev_pid.lock().unwrap();
        *pid_guard = Some(child.pid());
    }

    *child_guard = Some(child);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let _ = app_handle.emit("nextjs-dev-log", String::from_utf8_lossy(&line).to_string());
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    if text.contains("npm notice") || text.contains("npm WARN") {
                        let _ = app_handle.emit("nextjs-dev-log", text);
                    } else {
                        let _ = app_handle.emit("nextjs-dev-log", format!("ERROR: {}", text));
                    }
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let _ = app_handle.emit("nextjs-dev-log", get_terminated_msg(payload.code));
                    let state = app_handle.state::<CliState>();
                    let mut child_guard = state.child.lock().unwrap();
                    *child_guard = None;
                }
                _ => {}
            }
        }
    });

    Ok("Iniciado com sucesso".to_string())
}

#[command]
fn start_npm_install(app: tauri::AppHandle, state: State<'_, CliState>, project_path: String) -> Result<String, String> {
    let mut sidecar_command = app.shell().command("cmd")
        .args(vec!["/c", "npm install --prefer-offline --no-audit --no-fund --legacy-peer-deps"])
        .current_dir(&project_path);

    // Injetar o Portable Node.js se existir na máquina do cliente
    if let Ok(home) = app.path().home_dir() {
        let node_path = home.join(".metabuilder").join("node20");
        if node_path.exists() {
            let current_path = std::env::var("PATH").unwrap_or_default();
            let new_path = format!("{};{}", node_path.to_string_lossy(), current_path);
            sidecar_command = sidecar_command.env("PATH", new_path);
        }
    }

    let (mut rx, child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    {
        let mut pid_guard = state.dev_pid.lock().unwrap();
        *pid_guard = Some(child.pid());
    }
    {
        let mut child_guard = state.child.lock().unwrap();
        *child_guard = Some(child);
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app_handle.emit("nextjs-dev-log", get_build_start_msg());
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let _ = app_handle.emit("nextjs-dev-log", String::from_utf8_lossy(&line).to_string());
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    if text.contains("npm notice") || text.contains("npm WARN") {
                        let _ = app_handle.emit("nextjs-dev-log", text);
                    } else {
                        let _ = app_handle.emit("nextjs-dev-log", format!("ERROR: {}", text));
                    }
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let state = app_handle.state::<CliState>();
                    let mut child_guard = state.child.lock().unwrap();
                    *child_guard = None;
                    let mut pid_guard = state.dev_pid.lock().unwrap();
                    *pid_guard = None;
                    let code = payload.code.unwrap_or(-1);
                    if code == 0 {
                        let _ = app_handle.emit("nextjs-dev-log", get_build_success_msg());
                        let _ = app_handle.emit("npm-install-done", true);
                    } else {
                        let _ = app_handle.emit("nextjs-dev-log", get_build_fail_msg(code));
                        let _ = app_handle.emit("npm-install-done", false);
                    }
                }
                _ => {}
            }
        }
    });

    Ok("Install iniciado".to_string())
}

#[command]
fn start_nextjs_server(app: tauri::AppHandle, state: State<'_, CliState>, project_path: String) -> Result<String, String> {
    let mut child_guard = state.child.lock().unwrap();
    if child_guard.is_some() {
        return Ok("Já está rodando".to_string());
    }

    let sidecar_command = app.shell().command("cmd")
        .args(vec!["/c", "set \"DATABASE_URL=\" && set \"NEXT_PUBLIC_SUPABASE_URL=\" && set \"SUPABASE_SERVICE_ROLE_KEY=\" && npm run dev"])
        .current_dir(&project_path);

    let (mut rx, child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    {
        let mut pid_guard = state.dev_pid.lock().unwrap();
        *pid_guard = Some(child.pid());
    }
    *child_guard = Some(child);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let _ = app_handle.emit("nextjs-dev-log", String::from_utf8_lossy(&line).to_string());
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let _ = app_handle.emit("nextjs-dev-log", format!("ERROR: {}", String::from_utf8_lossy(&line)));
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let _ = app_handle.emit("nextjs-dev-log", get_terminated_msg(payload.code));
                    let state = app_handle.state::<CliState>();
                    let mut child_guard = state.child.lock().unwrap();
                    *child_guard = None;
                }
                _ => {}
            }
        }
    });

    Ok("Servidor iniciado".to_string())
}

// ─────────────────────────────────────────────────────────────────────────────
// Módulo 9.5 — Comandos Spring Boot
// ─────────────────────────────────────────────────────────────────────────────

/// Verifica se o Node está disponível (via Portable ou Global).
#[command]
fn check_node_available(app: tauri::AppHandle) -> Result<(), String> {
    // 1. Verifica portable Node
    if let Ok(home) = app.path().home_dir() {
        let node_path = home.join(".metabuilder").join("node20");
        if node_path.exists() {
            return Ok(());
        }
    }

    // 2. Verifica Node global
    #[cfg(target_os = "windows")]
    let output = match std::process::Command::new("where.exe")
        .arg("node")
        .output() {
            Ok(o) => o,
            Err(e) => return Err(format!("Falha ao executar where.exe: {}", e)),
        };

    #[cfg(not(target_os = "windows"))]
    let output = match std::process::Command::new("which")
        .arg("node")
        .output() {
            Ok(o) => o,
            Err(e) => return Err(format!("Falha ao executar which: {}", e)),
        };

    if output.status.success() {
        Ok(())
    } else {
        Err("node not found in PATH".to_string())
    }
}

/// Verifica se o JDK está disponível no PATH.
/// IMPORTANTE: `java -version` imprime na stderr — checar stderr, não stdout.
#[command]
fn check_java_available(app: tauri::AppHandle) -> Result<(), String> {
    // 1. Verificar JDK Portátil
    if let Ok(home) = app.path().home_dir() {
        let jdk_bin = home.join(".metabuilder").join("jdk21").join("bin").join("java.exe");
        if jdk_bin.exists() {
            return Ok(());
        }
    }

    // 2. Verificar JDK Global no PATH
    let output = std::process::Command::new("java")
        .arg("-version")
        .output()
        .map_err(|_| "java not found — JDK não encontrado no PATH".to_string())?;

    // java -version sempre imprime na stderr (comportamento padrão do JVM)
    // A presença de qualquer output na stderr indica que Java existe
    if !output.stderr.is_empty() || output.status.success() {
        Ok(())
    } else {
        Err("java not found — verifique se o JDK 21 está instalado e no PATH".to_string())
    }
}

/// Inicia o backend Spring Boot via `mvn spring-boot:run` (ou `mvnw` se disponível).
/// Emite logs no canal 'spring-boot-log', análogo ao 'nextjs-dev-log'.
#[command]
fn start_spring_boot(
    app: tauri::AppHandle,
    state: State<'_, SpringState>,
    project_path: String
) -> Result<String, String> {
    let mut child_guard = state.child.lock().unwrap();
    if child_guard.is_some() {
        return Ok("Spring Boot já está rodando".to_string());
    }

    // Verificar se existe Maven Wrapper (mvnw) na pasta do projeto — preferir sobre mvn global
    let mvnw_path = std::path::Path::new(&project_path).join("mvnw.cmd");
    let mvnw_unix = std::path::Path::new(&project_path).join("mvnw");

    // Auto-inject Maven Wrapper se não existir
    if !mvnw_path.exists() && !mvnw_unix.exists() {
        let _ = std::fs::write(&mvnw_path, include_str!("maven_wrapper/mvnw.cmd"));
        let _ = std::fs::write(&mvnw_unix, include_str!("maven_wrapper/mvnw"));
        let mvn_dir = std::path::Path::new(&project_path).join(".mvn").join("wrapper");
        let _ = std::fs::create_dir_all(&mvn_dir);
        let _ = std::fs::write(mvn_dir.join("maven-wrapper.properties"), include_str!("maven_wrapper/maven-wrapper.properties"));
    }

    let (cmd, cmd_args): (&str, Vec<&str>) = if mvnw_path.exists() {
        ("cmd", vec!["/c", "mvnw.cmd spring-boot:run"])
    } else if mvnw_unix.exists() {
        ("bash", vec!["-c", "./mvnw spring-boot:run"])
    } else {
        // Fallback: mvn global
        ("cmd", vec!["/c", "mvn spring-boot:run"])
    };

    let mut sidecar_command = app.shell().command(cmd)
        .args(cmd_args)
        .current_dir(&project_path);

    // Injetar o Portable JDK 21 se existir na máquina do cliente
    if let Ok(home) = app.path().home_dir() {
        let jdk_path = home.join(".metabuilder").join("jdk21");
        if jdk_path.exists() {
            sidecar_command = sidecar_command.env("JAVA_HOME", jdk_path.to_string_lossy().to_string());
        }
    }

    let (mut rx, child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    {
        let mut pid_guard = state.spring_pid.lock().unwrap();
        *pid_guard = Some(child.pid());
    }
    *child_guard = Some(child);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let text = String::from_utf8_lossy(&line).to_string();
                    let _ = app_handle.emit("spring-boot-log", text);
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    // Spring Boot / Maven emitem bastante na stderr — não é necessariamente erro
                    let text = String::from_utf8_lossy(&line).to_string();
                    let _ = app_handle.emit("spring-boot-log", text);
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let _ = app_handle.emit(
                        "spring-boot-log",
                        get_terminated_msg(payload.code)
                    );
                    let state = app_handle.state::<SpringState>();
                    let mut child_guard = state.child.lock().unwrap();
                    *child_guard = None;
                    let mut pid_guard = state.spring_pid.lock().unwrap();
                    *pid_guard = None;
                }
                _ => {}
            }
        }
    });

    Ok("Spring Boot iniciado".to_string())
}

/// Para o processo Spring Boot (análogo a stopcli / kill_dev_process_tree).
#[command]
fn stop_spring_boot(state: State<'_, SpringState>) -> Result<String, String> {
    // Matar pelo PID (processo tree completo)
    {
        let mut pid_guard = state.spring_pid.lock().unwrap();
        if let Some(pid) = pid_guard.take() {
            #[cfg(target_os = "windows")]
            {
                use std::process::Command;
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let _ = Command::new("taskkill")
                    .args(["/F", "/T", "/PID", &pid.to_string()])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
            }
            #[cfg(not(target_os = "windows"))]
            {
                use std::process::Command;
                let _ = Command::new("kill")
                    .args(["-9", &pid.to_string()])
                    .output();
            }
        }
    }

    // Matar o CommandChild do tauri-plugin-shell (fallback)
    let mut child_guard = state.child.lock().unwrap();
    if let Some(child) = child_guard.take() {
        let _ = child.kill();
    }

    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("cmd")
            .args(["/c", "for /f \"tokens=5\" %a in ('netstat -aon ^| findstr :8080 ^| findstr LISTENING') do taskkill /F /PID %a"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }

    Ok("Spring Boot parado".to_string())
}

/// Dispara a compilação de um arquivo Java em background para gatilho do Hot-Reload (DevTools)
#[command]
fn compile_java_workspace(app: tauri::AppHandle, project_path: String) -> Result<String, String> {
    let mvnw_path = std::path::Path::new(&project_path).join("mvnw.cmd");
    let mvnw_unix = std::path::Path::new(&project_path).join("mvnw");

    let (cmd, cmd_args): (&str, Vec<&str>) = if mvnw_path.exists() {
        ("cmd", vec!["/c", "mvnw.cmd compile"])
    } else if mvnw_unix.exists() {
        ("bash", vec!["-c", "./mvnw compile"])
    } else {
        ("cmd", vec!["/c", "mvn compile"])
    };

    let mut sidecar_command = app.shell().command(cmd)
        .args(cmd_args)
        .current_dir(&project_path);

    if let Ok(home) = app.path().home_dir() {
        let jdk_path = home.join(".metabuilder").join("jdk21");
        if jdk_path.exists() {
            sidecar_command = sidecar_command.env("JAVA_HOME", jdk_path.to_string_lossy().to_string());
        }
    }

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok((mut rx, _)) = sidecar_command.spawn() {
            while let Some(event) = rx.recv().await {
                if let tauri_plugin_shell::process::CommandEvent::Stderr(line) = event {
                    let text = String::from_utf8_lossy(&line).to_string();
                    if text.to_lowercase().contains("error") || text.to_lowercase().contains("failure") {
                       let _ = app_clone.emit("spring-boot-log", format!("[HOT-RELOAD ERROR]: {}", text));
                    }
                }
            }
        }
    });

    Ok("Compiling...".to_string())
}

#[command]
fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

#[command]
fn statuscli(state: State<'_, CliState>) -> Result<bool, String> {
    let child_guard = state.child.lock().unwrap();
    Ok(child_guard.is_some())
}

#[command]
async fn runsynccli(app: tauri::AppHandle, config_path: Option<String>, lang: Option<String>, projects: Option<Vec<String>>) -> Result<String, String> {
    let mut args = vec!["--headless".to_string(), "--action=sync".to_string()];

    if let Some(cfg) = config_path {
        args.push(format!("--config={}", cfg));
    }

    // Escopo da sincronização: apenas estes projetos (ids). Sem o parâmetro, sincroniza todos.
    if let Some(ids) = projects {
        let ids: Vec<String> = ids.into_iter().filter(|s| !s.trim().is_empty()).collect();
        if !ids.is_empty() {
            args.push(format!("--projects={}", ids.join(",")));
        }
    }

    if let Ok(local_data_dir) = app.path().app_local_data_dir() {
        let logs_dir = local_data_dir.join("logs");
        if let Some(logs_str) = logs_dir.to_str() {
            args.push(format!("--log-dir={}", logs_str));
        }
    }

    let active_lang = lang.unwrap_or_else(|| read_saved_language());
    args.push(format!("--lang={}", active_lang));

    let sidecar_command = app.shell().sidecar("cli").unwrap().args(args);
    let (mut rx, _child) = sidecar_command.spawn().map_err(|e| e.to_string())?;

    let app_clone = app.clone();
    
    // We wait for the process to finish by reading the events
    let mut exit_code = None;
    
    while let Some(event) = rx.recv().await {
        match event {
            tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                let text = String::from_utf8_lossy(&line).to_string();
                let _ = app_clone.emit("sync-log", text);
            }
            tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                let text = String::from_utf8_lossy(&line).to_string();
                let _ = app_clone.emit("sync-log", format!("ERROR: {}", text));
            }
            tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                exit_code = payload.code;
            }
            _ => {}
        }
    }

    if let Some(code) = exit_code {
        if code == 0 {
            match active_lang.as_str() {
                "en" => Ok("Synchronization finished successfully".to_string()),
                "es" => Ok("Sincronización finalizada con éxito".to_string()),
                _ => Ok("Sincronização finalizada com sucesso".to_string()),
            }
        } else {
            match active_lang.as_str() {
                "en" => Err(format!("Process finished with error (code {})", code)),
                "es" => Err(format!("Proceso finalizado con error (código {})", code)),
                _ => Err(format!("Processo finalizado com erro (código {})", code)),
            }
        }
    } else {
        match active_lang.as_str() {
            "en" => Err("Process terminated unexpectedly".to_string()),
            "es" => Err("Proceso finalizado de forma inesperada".to_string()),
            _ => Err("Processo finalizado de forma inesperada".to_string()),
        }
    }
}

/// Abre uma URL no navegador padrão do sistema.
/// Executado do lado Rust para contornar restrições de ACL do plugin opener.
#[command]
fn openbrowser(app: tauri::AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Executa um instalador MSI de forma nativa e independente.
#[command]
fn runinstaller(path: String) -> Result<(), String> {
    std::process::Command::new("msiexec")
        .args(&["/i", &path])
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[command]
fn spawn_pty(app: tauri::AppHandle, state: State<'_, PtyState>, rows: u16, cols: u16) -> Result<(), String> {
    let pty_system = NativePtySystem::default();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }).map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    let cmd = CommandBuilder::new("powershell.exe");
    #[cfg(not(target_os = "windows"))]
    let cmd = CommandBuilder::new("bash");

    let _child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    
    *state.pty_master.lock().unwrap() = Some(pair.master);
    *state.pty_writer.lock().unwrap() = Some(writer);
    
    std::thread::spawn(move || {
        let mut buf = [0u8; 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let _ = app.emit("pty_output", buf[..n].to_vec());
                }
                Err(_) => break,
            }
        }
    });

    Ok(())
}

#[command]
fn write_pty(state: State<'_, PtyState>, data: String) -> Result<(), String> {
    if let Some(writer) = state.pty_writer.lock().unwrap().as_mut() {
        let _ = writer.write_all(data.as_bytes());
    }
    Ok(())
}

#[command]
fn resize_pty(state: State<'_, PtyState>, rows: u16, cols: u16) -> Result<(), String> {
    if let Some(master) = state.pty_master.lock().unwrap().as_ref() {
        let _ = master.resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        });
    }
    Ok(())
}

#[command]
fn update_tray_menu(
    app: tauri::AppHandle,
    is_logged_in: bool,
    is_admin: bool,
    tunnel_active: bool,
    workspaces: Vec<WorkspaceInfo>
) -> Result<(), String> {
    use tauri::menu::{Menu, PredefinedMenuItem};

    let state = app.state::<TrayState>();

    // 1. Atualiza estados internos
    *state.is_admin.lock().unwrap() = is_admin;
    *state.tunnel_active.lock().unwrap() = tunnel_active;
    *state.workspaces.lock().unwrap() = workspaces;

    // 2. Se não estiver logado, desabilita todos os itens de ação
    if !is_logged_in {
        let _ = state.new_ws_i.set_enabled(false);
        let _ = state.new_proj_i.set_enabled(false);
        let _ = state.sync_byoc_i.set_enabled(false);
        let _ = state.start_tunnel_i.set_enabled(false);
        let _ = state.stop_tunnel_i.set_enabled(false);
        return Ok(());
    }

    // 3. Logado: aplica enable/disable conforme permissões e estado
    let _ = state.new_ws_i.set_enabled(is_admin);
    let _ = state.new_proj_i.set_enabled(true);
    let _ = state.sync_byoc_i.set_enabled(true);
    let _ = state.start_tunnel_i.set_enabled(!tunnel_active);
    let _ = state.stop_tunnel_i.set_enabled(tunnel_active);

    // 3. Reconstrói o menu completo com o submenu de workspaces atualizado
    let workspaces_snap = state.workspaces.lock().unwrap();
    
    let mut ws_menu_items: Vec<tauri::menu::MenuItem<tauri::Wry>> = Vec::new();
    for ws in workspaces_snap.iter() {
        let id = format!("new_proj_{}", ws.slug);
        match tauri::menu::MenuItem::with_id(&app, &id, &ws.name, true, None::<&str>) {
            Ok(item) => ws_menu_items.push(item),
            Err(_) => {
                // ID já existe — cria com sufixo único para evitar conflito
                let fallback_id = format!("new_proj_{}_t{}", ws.slug, std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis());
                if let Ok(item) = tauri::menu::MenuItem::with_id(&app, &fallback_id, &ws.name, true, None::<&str>) {
                    ws_menu_items.push(item);
                }
            }
        }
    }
    drop(workspaces_snap);

    let proj_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = ws_menu_items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();

    let mut menu_items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = Vec::new();

    menu_items.push(&state.show_i);
    menu_items.push(&state.hide_i);

    let sep1 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    menu_items.push(&sep1);

    if is_admin {
        menu_items.push(&state.new_ws_i);
    }

    let submenu_holder;
    if proj_refs.is_empty() {
        menu_items.push(&state.new_proj_i);
    } else {
        let sub = tauri::menu::Submenu::with_items(&app, "Novo Projeto", true, &proj_refs)
            .map_err(|e| e.to_string())?;
        submenu_holder = Some(sub);
        menu_items.push(submenu_holder.as_ref().unwrap() as &dyn tauri::menu::IsMenuItem<tauri::Wry>);
    }

    menu_items.push(&state.sync_byoc_i);

    let sep2 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    menu_items.push(&sep2);

    // Ambos os itens de túnel ficam visíveis; apenas um habilitado por vez
    menu_items.push(&state.start_tunnel_i);
    menu_items.push(&state.stop_tunnel_i);

    let sep3 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    menu_items.push(&sep3);
    menu_items.push(&state.quit_i);

    let menu = Menu::with_items(&app, &menu_items).map_err(|e| e.to_string())?;

    if let Some(tray) = app.tray_by_id("main_tray") {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn read_saved_language() -> String {
    // 1. Tenta carregar de ~/.metabuilder/language.txt
    if let Ok(user_profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let lang_file = std::path::PathBuf::from(user_profile).join(".metabuilder").join("language.txt");
        if let Ok(content) = std::fs::read_to_string(lang_file) {
            let trimmed = content.trim().to_lowercase();
            if trimmed == "en" || trimmed == "es" || trimmed == "pt" {
                return trimmed;
            }
        }
    }
    // 2. Tenta carregar de %APPDATA%/.metabuilder/language.txt
    if let Ok(app_data) = std::env::var("APPDATA") {
        let lang_file = std::path::PathBuf::from(app_data).join(".metabuilder").join("language.txt");
        if let Ok(content) = std::fs::read_to_string(lang_file) {
            let trimmed = content.trim().to_lowercase();
            if trimmed == "en" || trimmed == "es" || trimmed == "pt" {
                return trimmed;
            }
        }
    }
    // 3. Tenta carregar de temp_dir/metabuilder_language.txt
    let temp_file = std::env::temp_dir().join("metabuilder_language.txt");
    if let Ok(content) = std::fs::read_to_string(temp_file) {
        let trimmed = content.trim().to_lowercase();
        if trimmed == "en" || trimmed == "es" || trimmed == "pt" {
            return trimmed;
        }
    }
    "pt".to_string()
}

fn get_build_start_msg() -> String {
    match read_saved_language().as_str() {
        "en" => "[Build] Starting npm install...".to_string(),
        "es" => "[Build] Iniciando npm install...".to_string(),
        _ => "[Build] Iniciando npm install...".to_string(),
    }
}

fn get_build_success_msg() -> String {
    match read_saved_language().as_str() {
        "en" => "[Build] npm install completed successfully!".to_string(),
        "es" => "[Build] ¡npm install completado con éxito!".to_string(),
        _ => "[Build] npm install concluído com sucesso!".to_string(),
    }
}

fn get_build_fail_msg(code: i32) -> String {
    match read_saved_language().as_str() {
        "en" => format!("[Build] npm install failed with code {}", code),
        "es" => format!("[Build] npm install falló con código {}", code),
        _ => format!("[Build] npm install falhou com código {}", code),
    }
}

fn get_terminated_msg(code: Option<i32>) -> String {
    match read_saved_language().as_str() {
        "en" => format!("Terminated with code {:?}", code),
        "es" => format!("Terminado con código {:?}", code),
        _ => format!("Encerrado com código {:?}", code),
    }
}

#[tauri::command]
fn save_language(lang: String) -> Result<(), String> {
    let valid_lang = match lang.to_lowercase().as_str() {
        "en" => "en",
        "es" => "es",
        _ => "pt",
    };

    if let Ok(user_profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let dir = std::path::PathBuf::from(user_profile).join(".metabuilder");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("language.txt"), valid_lang);
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        let dir = std::path::PathBuf::from(app_data).join(".metabuilder");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("language.txt"), valid_lang);
    }
    let temp_file = std::env::temp_dir().join("metabuilder_language.txt");
    let _ = std::fs::write(temp_file, valid_lang);
    Ok(())
}

#[tauri::command]
fn get_saved_language() -> String {
    read_saved_language()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }

            if let Some(url) = args.iter().find(|a| a.starts_with("metabuilder://")) {
                let _ = app.emit("deep-link://new-url", vec![url.clone()]);
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(all(debug_assertions, windows))]
            app.deep_link().register_all()?;

            app.manage(CliState {
                child: Mutex::new(None),
                dev_pid: Mutex::new(None),
            });

            app.manage(DevServers {
                sessions: Mutex::new(std::collections::HashMap::new()),
                swept: std::sync::atomic::AtomicBool::new(false),
            });

            app.manage(PtyState {
                pty_master: Mutex::new(None),
                pty_writer: Mutex::new(None),
            });

            // Spring Boot state — separado do CliState, nunca compartilhar
            app.manage(SpringState {
                child: Mutex::new(None),
                spring_pid: Mutex::new(None),
            });


            // Set up Global Shortcut
            let shortcut = Shortcut::from_str("ctrl+shift+m").unwrap();
            let _ = app.global_shortcut().on_shortcut(shortcut, |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            });

            // Set up System Tray
            let show_i = MenuItem::with_id(app, "show", "Mostrar IDE", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "Esconder IDE", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
            let new_ws_i = MenuItem::with_id(app, "new_ws", "Novo Workspace", true, None::<&str>)?;
            let new_proj_i = MenuItem::with_id(app, "new_proj", "Novo Projeto", true, None::<&str>)?;
            let sync_byoc_i = MenuItem::with_id(app, "sync_byoc", "Sincronizar BYOC", true, None::<&str>)?;
            let start_tunnel_i = MenuItem::with_id(app, "start_tunnel", "Iniciar Túnel", true, None::<&str>)?;
            let stop_tunnel_i = MenuItem::with_id(app, "stop_tunnel", "Parar Túnel", true, None::<&str>)?;

            // Estado inicial: usuário não está logado — desabilita todos os itens de ação
            // Serão habilitados dinamicamente após o login via update_tray_menu
            let _ = new_ws_i.set_enabled(false);
            let _ = new_proj_i.set_enabled(false);
            let _ = sync_byoc_i.set_enabled(false);
            let _ = start_tunnel_i.set_enabled(false);
            let _ = stop_tunnel_i.set_enabled(false);

            let menu = Menu::with_items(
                app,
                &[
                    &show_i,
                    &hide_i,
                    &PredefinedMenuItem::separator(app)?,
                    &new_ws_i,
                    &new_proj_i,
                    &sync_byoc_i,
                    &PredefinedMenuItem::separator(app)?,
                    &start_tunnel_i,
                    &stop_tunnel_i,
                    &PredefinedMenuItem::separator(app)?,
                    &quit_i,
                ],
            )?;

            app.manage(TrayState {
                show_i,
                hide_i,
                quit_i,
                new_ws_i,
                new_proj_i,
                sync_byoc_i,
                start_tunnel_i,
                stop_tunnel_i,
                workspaces: Mutex::new(Vec::new()),
                is_admin: Mutex::new(false),
                tunnel_active: Mutex::new(false),
            });

            let _tray = TrayIconBuilder::with_id("main_tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        "hide" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.hide();
                            }
                        }
                        "quit" => std::process::exit(0),
                        "new_ws" => { let _ = app.emit("tray-event", "new_ws"); },
                        "new_proj" => { let _ = app.emit("tray-event", "new_proj"); },
                        "sync_byoc" => { let _ = app.emit("tray-event", "sync_byoc"); },
                        "start_tunnel" => { let _ = app.emit("tray-event", "start_tunnel"); },
                        "stop_tunnel" => { let _ = app.emit("tray-event", "stop_tunnel"); },
                        id if id.starts_with("new_proj_") => { 
                            let _ = app.emit("tray-event", id); 
                        },
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button, button_state, .. } = event {
                        if button == MouseButton::Left && button_state == MouseButtonState::Up {
                            if let Some(window) = tray.app_handle().get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // Grava o HTML da splash em um arquivo temporário e carrega via file://
            // WebView2 (Windows) bloqueia data: URIs mas aceita file:// sem problemas.
            let splash_html_raw = include_str!("../splash.html");
            let version = app.package_info().version.to_string();
            let saved_lang = read_saved_language();
            let splash_html = splash_html_raw
                .replace("<span id=\"version\">v1.0</span>", &format!("<span id=\"version\">v{}</span>", version))
                .replace("window.__INITIAL_LANG__ = 'pt'", &format!("window.__INITIAL_LANG__ = '{}'", saved_lang));
            
            let splash_path = std::env::temp_dir().join(format!("metabuilder_splash_{}_{}.html", version, saved_lang));
            std::fs::write(&splash_path, splash_html)
                .expect("Falha ao escrever splash.html temporário");

            // Converte o caminho para URL file:// compatível com qualquer OS
            let splash_url_str = format!("file:///{}?lang={}", splash_path.to_string_lossy().replace('\\', "/"), saved_lang);
            let splash_url = tauri::Url::parse(&splash_url_str)
                .expect("URL da splash inválida");

            let _splash_window = tauri::WebviewWindowBuilder::new(
                app,
                "splashscreen",
                tauri::WebviewUrl::External(splash_url),
            )
            .title("MetaBuilder PRO")
            .inner_size(600.0, 380.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .center()
            .visible(true)
            .build()?;

            // Transição: aguarda animação completa e mostra a janela principal
            let app_handle = app.handle().clone();
            let splash_path_cleanup = splash_path.clone();
            std::thread::spawn(move || {
                // Aguarda a animação de progresso rodar completamente
                // 6 steps × ~450ms + fadeIn 350ms + margem = ~3.5s
                std::thread::sleep(std::time::Duration::from_millis(3500));

                // Fecha a splash e mostra a janela principal
                if let Some(splash) = app_handle.get_webview_window("splashscreen") {
                    let _ = splash.close();
                }
                if let Some(main) = app_handle.get_webview_window("main") {
                    let _ = main.show();
                    let _ = main.set_focus();
                }

                // Limpa o arquivo temporário da splash
                let _ = std::fs::remove_file(splash_path_cleanup);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startcli,
            stopcli,
            start_nextjs_dev,
            start_npm_install,
            start_nextjs_server,
            dev_server_start,
            dev_server_stop,
            dev_server_stop_all,
            dev_server_list,
            dev_server_orphans,
            dev_server_kill_orphans,
            statuscli,
            runsynccli,
            openbrowser,
            runinstaller,
            spawn_pty,
            write_pty,
            resize_pty,
            update_tray_menu,
            open_devtools,
            open_in_explorer,
            check_node_available,
            check_java_available,
            start_spring_boot,
            stop_spring_boot,
            compile_java_workspace,
            save_language,
            get_saved_language
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::ExitRequested { .. } => {
                let state = app_handle.state::<CliState>();
                kill_dev_process_tree(&state);
                let devs = app_handle.state::<DevServers>();
                let all: Vec<DevSession> = devs.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
                for s in all { stop_session(s); }
            }
            tauri::RunEvent::WindowEvent { label, event: window_event, .. } => {
                if label == "main" {
                    if let tauri::WindowEvent::Destroyed = window_event {
                        let state = app_handle.state::<CliState>();
                        kill_dev_process_tree(&state);
                        let devs = app_handle.state::<DevServers>();
                        let all: Vec<DevSession> = devs.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
                        for s in all { stop_session(s); }
                        std::process::exit(0);
                    }
                }
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod dev_server_tests {
    use super::*;

    #[test]
    fn porta_ocupada_nao_e_livre_e_a_solta_volta_a_ser() {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(!port_is_free(port));
        drop(l);
        assert!(port_is_free(port));
    }

    #[test]
    fn porta_lida_da_linha_do_next() {
        assert_eq!(port_from_log("   - Local:        http://localhost:3001"), Some(3001));
        assert_eq!(port_from_log("   - Network:      http://172.19.160.1:3000"), None);
        assert_eq!(port_from_log("Ready in 443ms"), None);
    }
}
