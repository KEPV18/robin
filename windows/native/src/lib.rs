//! Low latency, 16 kHz mono processing. The recogniser and owner checks stay in
//! Python. Working buffers belong to the capture thread and never touch disk.
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{cell::RefCell, sync::Arc};

struct Correlator {
    forward: Arc<dyn Fft<f32>>,
    inverse: Arc<dyn Fft<f32>>,
    microphone: Vec<Complex32>,
    playback: Vec<Complex32>,
    scratch: Vec<Complex32>,
}

impl Correlator {
    fn new(n: usize) -> Self {
        let mut planner = FftPlanner::new();
        let forward = planner.plan_fft_forward(n);
        let inverse = planner.plan_fft_inverse(n);
        let scratch = forward
            .get_inplace_scratch_len()
            .max(inverse.get_inplace_scratch_len());
        Self {
            forward,
            inverse,
            microphone: vec![Complex32::default(); n],
            playback: vec![Complex32::default(); n],
            scratch: vec![Complex32::default(); scratch],
        }
    }

    // Estimate delay and signed gain. Only remove the fitted component. A
    // person talking at the same time must be left audible to the wake gate.
    fn subtract(&mut self, samples: &mut [f32], reference: &[f32]) -> bool {
        let energy = |s: &[f32]| s.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>();
        let power = energy(samples);
        if power < 1e-9 {
            return false;
        }
        let (x, y) = (&mut self.microphone, &mut self.playback);
        x.fill(Complex32::default());
        y.fill(Complex32::default());
        for (v, &s) in x.iter_mut().zip(samples.iter()) {
            v.re = s;
        }
        for (v, &s) in y.iter_mut().zip(reference) {
            v.re = s;
        }
        self.forward.process_with_scratch(x, &mut self.scratch);
        self.forward.process_with_scratch(y, &mut self.scratch);
        for (a, b) in x.iter_mut().zip(y.iter()) {
            *a = a.conj() * b;
        }
        self.inverse.process_with_scratch(x, &mut self.scratch);
        let m = samples.len();
        let mut playing = energy(&reference[..m]);
        let mut best = (0usize, 0.0, 0.0);
        for i in 0..=reference.len() - m {
            if i > 0 {
                playing +=
                    f64::from(reference[i + m - 1]).powi(2) - f64::from(reference[i - 1]).powi(2);
            }
            if playing < 1e-9 {
                continue;
            }
            let corr = f64::from(x[i].re) / x.len() as f64;
            let score = corr * corr / (playing * power + 1e-12);
            if score > best.1 {
                best = (i, score, corr / playing);
            }
        }
        if best.1 < 0.24 * 0.24 {
            return false;
        }
        for (s, &r) in samples.iter_mut().zip(&reference[best.0..]) {
            *s -= best.2 as f32 * r;
        }
        true
    }
}

thread_local! {
    static ECHO: RefCell<Option<Correlator>> = const { RefCell::new(None) };
}

fn remove_echo(mic: &mut [f32], playback: &[f32]) -> bool {
    if mic.is_empty() || mic.len() > playback.len() || playback.len() > 65_536 {
        return false;
    }
    // No circular aliasing for the fully overlapping offsets.
    let n = playback.len().next_power_of_two();
    ECHO.with_borrow_mut(|cache| {
        if cache.as_ref().is_none_or(|c| c.microphone.len() != n) {
            *cache = Some(Correlator::new(n));
        }
        cache.as_mut().unwrap().subtract(mic, playback)
    })
}

/// # Safety
/// The caller owns 'mic_len' writable float samples and 'ref_len' separate,
/// readable samples, both alive for this call.
#[no_mangle]
pub unsafe extern "C" fn robin_echo(
    mic: *mut f32,
    mic_len: usize,
    reference: *const f32,
    ref_len: usize,
) -> i32 {
    if mic.is_null() || reference.is_null() || mic_len > ref_len || ref_len > 65_536 {
        return -1;
    }
    std::panic::catch_unwind(|| {
        let input = unsafe { std::slice::from_raw_parts_mut(mic, mic_len) };
        let playback = unsafe { std::slice::from_raw_parts(reference, ref_len) };
        i32::from(remove_echo(input, playback))
    })
    .unwrap_or(-1)
}

// High-pass at 85 Hz and a soft, smoothed gate below the measured room level.
// No change to VAD or voiceprint samples. Run only on admitted utterances.
fn clean(samples: &mut [f32]) {
    let mut previous = samples[0];
    let mut high = 0.0;
    for x in samples.iter_mut() {
        high = 0.9672 * (high + *x - previous);
        previous = *x;
        *x = high;
    }
    let level = |s: &[f32]| (s.iter().map(|v| v * v).sum::<f32>() / s.len() as f32).sqrt();
    let mut levels: Vec<_> = samples.chunks(512).map(level).collect();
    levels.sort_unstable_by(f32::total_cmp);
    let loud = levels[9 * levels.len() / 10];
    let floor = levels[levels.len() / 10].min(0.012).min(loud * 0.12);
    let peak = samples.iter().fold(0.0f32, |p, v| p.max(v.abs()));
    let gain = (0.085 / loud.max(0.001))
        .min(0.96 / peak.max(0.001))
        .clamp(1., 8.);
    let mut current = 1.;
    for frame in samples.chunks_mut(160) {
        let amount = if floor < 0.0001 {
            1.
        } else {
            ((level(frame) / floor - 1.) * 0.45 + 0.45).clamp(0.45, 1.)
        };
        for x in frame {
            current += (amount - current) * if amount > current { 0.04 } else { 0.004 };
            *x = (*x * gain * current).clamp(-1., 1.);
        }
    }
}

/// # Safety
/// The input is an exclusively borrowed slice of 'len' aligned floats.
#[no_mangle]
pub unsafe extern "C" fn robin_clean(samples: *mut f32, len: usize) -> i32 {
    if samples.is_null() || !(512..=1_920_000).contains(&len) {
        return -1;
    }
    std::panic::catch_unwind(|| {
        let audio = unsafe { std::slice::from_raw_parts_mut(samples, len) };
        if audio.iter().any(|x| !x.is_finite()) {
            return -1;
        }
        clean(audio);
        0
    })
    .unwrap_or(-1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| ((i as f64 * 0.01234).sin() * 9713.23).sin() as f32)
            .collect()
    }

    #[test]
    fn rejects_short_reference_and_handles_silence() {
        assert!(!remove_echo(&mut [1., 2.], &[0.]));
        assert!(!remove_echo(&mut [0.; 2560], &[0.; 16000]));
        assert!(!remove_echo(&mut [0.7; 2560], &[0.; 16000]));
        let mut silence = [0.; 2048];
        clean(&mut silence);
        assert_eq!(silence, [0.; 2048]);
    }

    #[test]
    fn suppresses_playback_with_unknown_delay_and_polarity() {
        let reference = signal(24000);
        for delay in [0, 1234, 21440] {
            let mut mic: Vec<_> = reference[delay..delay + 2560]
                .iter()
                .map(|s| -0.42 * s)
                .collect();
            assert!(remove_echo(&mut mic, &reference));
            assert!(mic.iter().all(|s| s.abs() < 0.00001));
        }
    }
    #[test]
    fn preserves_interruption_and_limits_gain() {
        let reference = signal(8000);
        let user: Vec<_> = (0..2560).map(|i| 0.1 * (i as f32 * 0.1).sin()).collect();
        let mut mic: Vec<_> = reference[512..]
            .iter()
            .zip(&user)
            .map(|(s, u)| 0.35 * s + u)
            .collect();
        assert!(remove_echo(&mut mic, &reference));
        let mse: f32 = mic
            .iter()
            .zip(user)
            .map(|(s, u)| (s - u).powi(2))
            .sum::<f32>()
            / mic.len() as f32;
        assert!(mse < 0.0001);
        clean(&mut mic);
        assert!(mic.iter().all(|s| s.abs() <= 1.));
        assert!(mic.iter().any(|s| s.abs() > 0.05));
    }
}
