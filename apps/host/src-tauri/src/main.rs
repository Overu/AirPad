#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use airpad_virtual_gamepad::{validate, Output, Pad};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

struct Update {
    pads: Vec<Pad>,
    created: Instant,
    done: oneshot::Sender<Result<(), String>>,
}

// The WebView never waits on a driver lock. The worker exclusively owns all USB targets.
fn start_output() -> mpsc::SyncSender<Update> {
    let (sender, receiver) = mpsc::sync_channel::<Update>(1);
    std::thread::spawn(move || {
        let mut output = Output::default();
        loop {
            match receiver.recv_timeout(Duration::from_millis(500)) {
                Ok(update) => {
                    let result = if update.done.is_closed()
                        || update.created.elapsed() > Duration::from_millis(200)
                    {
                        Err("Expired gamepad update".into())
                    } else {
                        output.sync(&update.pads, update.created)
                    };
                    let failed = result.is_err();
                    if update.done.send(result).is_err() || failed {
                        output.clear();
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => output.clear(),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
    sender
}

#[tauri::command]
async fn sync_gamepads(
    pads: Vec<Pad>,
    state: tauri::State<'_, mpsc::SyncSender<Update>>,
) -> Result<(), String> {
    validate(&pads)?;
    let (done, reply) = oneshot::channel();
    state
        .try_send(Update {
            pads,
            created: Instant::now(),
            done,
        })
        .map_err(|_| "Xbox worker busy")?;
    tokio::time::timeout(Duration::from_secs(3), reply)
        .await
        .map_err(|_| "Xbox driver timed out")?
        .map_err(|_| "Xbox worker stopped")?
}

fn main() {
    let state = start_output();
    tauri::Builder::default()
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("AirPad Host")
            .inner_size(960.0, 720.0)
            .on_navigation(|url| {
                (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                    || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
            })
            .build()?;
            Ok(())
        })
        .manage(state)
        .invoke_handler(tauri::generate_handler![sync_gamepads])
        .run(tauri::generate_context!())
        .expect("AirPad Host failed to start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_discards_expired_reports_and_accepts_stop_afterwards() {
        let sender = start_output();
        for (age, expired) in [(300, true), (0, false)] {
            let (done, reply) = oneshot::channel();
            sender
                .send(Update {
                    pads: vec![],
                    created: Instant::now() - Duration::from_millis(age),
                    done,
                })
                .unwrap();
            assert_eq!(reply.blocking_recv().unwrap().is_err(), expired);
        }
    }
}
