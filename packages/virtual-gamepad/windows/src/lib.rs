use serde::Deserialize;
use std::collections::HashSet;
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pad {
    pub id: String,
    pub buttons: u16,
    pub lx: f64,
    pub ly: f64,
    pub rx: f64,
    pub ry: f64,
    pub lt: f64,
    pub rt: f64,
}

pub fn validate(pads: &[Pad]) -> Result<(), String> {
    if pads.len() > 4 {
        return Err("At most four controllers are supported".into());
    }
    let mut ids = HashSet::new();
    for pad in pads {
        if pad.id.is_empty()
            || pad.id.len() > 512
            || !ids.insert(&pad.id)
            || [pad.lx, pad.ly, pad.rx, pad.ry]
                .iter()
                .any(|v| !v.is_finite() || !(-1.0..=1.0).contains(v))
            || [pad.lt, pad.rt]
                .iter()
                .any(|v| !v.is_finite() || !(0.0..=1.0).contains(v))
            || pad.buttons & !0xf3ff != 0
        {
            return Err("Invalid controller state".into());
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn axis(value: f64) -> i16 {
    if value < 0.0 {
        (value * 32768.0).round() as i16
    } else {
        (value * 32767.0).round() as i16
    }
}

#[cfg(windows)]
mod platform {
    use super::axis;
    use super::Pad;
    use std::{
        collections::{HashMap, HashSet},
        sync::Arc,
        time::{Duration, Instant},
    };
    use vigem_client::{Client, TargetId, XButtons, XGamepad, Xbox360Wired};

    #[derive(Default)]
    pub struct Output {
        client: Option<Arc<Client>>,
        pads: HashMap<String, Xbox360Wired<Arc<Client>>>,
    }
    impl Output {
        pub fn clear(&mut self) {
            self.pads.clear();
            self.client = None;
        }
        pub fn sync(&mut self, pads: &[Pad], created: Instant) -> Result<(), String> {
            let ids: HashSet<_> = pads.iter().map(|p| p.id.as_str()).collect();
            self.pads.retain(|id, _| ids.contains(id.as_str()));
            if !pads.is_empty() && self.client.is_none() {
                self.client = Some(Arc::new(
                    Client::connect().map_err(|e| format!("ViGEmBus unavailable: {e:?}"))?,
                ));
            }
            for pad in pads {
                if !self.pads.contains_key(&pad.id) {
                    // Device initialization can block. Release active inputs first.
                    for target in self.pads.values_mut() {
                        target
                            .update(&XGamepad::default())
                            .map_err(|e| format!("Unable to release controller: {e:?}"))?;
                    }
                    let mut target = Xbox360Wired::new(
                        self.client.as_ref().unwrap().clone(),
                        TargetId::XBOX360_WIRED,
                    );
                    target
                        .plugin()
                        .map_err(|e| format!("Unable to create virtual controller: {e:?}"))?;
                    target
                        .wait_ready()
                        .map_err(|e| format!("Virtual controller unavailable: {e:?}"))?;
                    self.pads.insert(pad.id.clone(), target);
                    if created.elapsed() > Duration::from_millis(200) {
                        // Keep devices neutral until a fresh snapshot arrives.
                        return Ok(());
                    }
                }
            }
            for pad in pads {
                if created.elapsed() > Duration::from_millis(200) {
                    return Err("Xbox driver stalled".into());
                }
                let state = XGamepad {
                    buttons: XButtons { raw: pad.buttons },
                    left_trigger: (pad.lt * 255.0).round() as u8,
                    right_trigger: (pad.rt * 255.0).round() as u8,
                    thumb_lx: axis(pad.lx),
                    thumb_ly: axis(-pad.ly),
                    thumb_rx: axis(pad.rx),
                    thumb_ry: axis(-pad.ry),
                };
                self.pads
                    .get_mut(&pad.id)
                    .unwrap()
                    .update(&state)
                    .map_err(|e| format!("Virtual controller update failed: {e:?}"))?;
            }
            Ok(())
        }
    }
}
#[cfg(not(windows))]
mod platform {
    use super::Pad;
    #[derive(Default)]
    pub struct Output;
    impl Output {
        pub fn clear(&mut self) {}
        pub fn sync(&mut self, pads: &[Pad], _: std::time::Instant) -> Result<(), String> {
            if pads.is_empty() {
                Ok(())
            } else {
                Err("Virtual Xbox output requires Windows".into())
            }
        }
    }
}
pub use platform::Output;
#[cfg(test)]
mod tests {
    use super::*;
    fn pad() -> Pad {
        Pad {
            id: "one".into(),
            buttons: 0x1000,
            lx: -1.0,
            ly: 1.0,
            rx: 0.0,
            ry: 0.0,
            lt: 0.0,
            rt: 1.0,
        }
    }
    #[test]
    fn axes_use_full_signed_range_and_y_is_inverted() {
        assert_eq!(axis(-1.0), i16::MIN);
        assert_eq!(axis(1.0), i16::MAX);
        assert_eq!(axis(0.0), 0);
        assert_eq!(axis(-pad().ly), i16::MIN);
    }
    #[test]
    fn validates_complete_snapshot() {
        assert!(validate(&[pad()]).is_ok());
        assert!(validate(&[pad(), pad()]).is_err());
        let mut invalid = pad();
        invalid.lx = f64::NAN;
        assert!(validate(&[invalid]).is_err());
        let mut invalid = pad();
        invalid.rt = 1.1;
        assert!(validate(&[invalid]).is_err());
        let too_many: Vec<_> = (0..5)
            .map(|i| Pad {
                id: i.to_string(),
                ..pad()
            })
            .collect();
        assert!(validate(&too_many).is_err());
        assert!(validate(&[Pad {
            buttons: 0x0400,
            ..pad()
        }])
        .is_err());
        assert!(validate(&[Pad {
            id: String::new(),
            ..pad()
        }])
        .is_err());
    }
}
