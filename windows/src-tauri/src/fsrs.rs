use crate::{int, num, J};
use serde_json::json;

// Same FSRS-5 weights, retention target and learning steps as the Swift scheduler.
const W: [f64; 19] = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925,
    1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];
pub const FIELDS: &[&str] = &[
    "state",
    "due_at",
    "stability",
    "difficulty",
    "elapsed_days",
    "scheduled_days",
    "reps",
    "lapses",
    "learning_step",
    "last_review_at",
    "updated_at",
];
fn initial(g: i32) -> f64 {
    W[4] - (W[5] * f64::from(g - 1)).exp() + 1.0
}

pub fn outcomes(c: &J, now: i64) -> Vec<J> {
    let state = int(c, "state");
    let s = num(c, "stability").max(0.1);
    let d = num(c, "difficulty").clamp(1.0, 10.0);
    let elapsed = if state == 0 {
        0.0
    } else {
        ((now as f64 - num(c, "last_review_at")) / 86400.0).max(0.0)
    };
    let recall = (1.0 + (19.0 / 81.0) * elapsed / s).powf(-0.5);
    let growth = W[8].exp() * (11.0 - d) * s.powf(-W[9]) * (W[10] * (1.0 - recall)).exp_m1();
    let mut previous = 0;
    let mut result = Vec::with_capacity(4);
    for grade in 1..=4 {
        let g = f64::from(grade);
        let difficulty = if state == 0 {
            initial(grade)
        } else {
            let delta = -W[6] * (g - 3.0) * (10.0 - d) / 9.0;
            W[7] * initial(4) + (1.0 - W[7]) * (d + delta)
        };
        let stability = if state == 0 {
            W[grade as usize - 1]
        } else if elapsed < 1.0 {
            s * (W[17] * (g - 3.0 + W[18])).exp()
        } else if grade == 1 {
            let ceiling = s / (W[17] * W[18]).exp();
            let lapse = W[11]
                * d.powf(-W[12])
                * ((s + 1.0).powf(W[13]) - 1.0)
                * (W[14] * (1.0 - recall)).exp();
            ceiling.min(lapse)
        } else {
            let modifier = match grade {
                2 => W[15],
                4 => W[16],
                _ => 1.0,
            };
            s * (1.0 + growth * modifier)
        };
        let (next, days, seconds) = if state == 2 && grade == 1 {
            (3, 0, 120)
        } else if state != 2 && grade < 3 {
            (
                if state == 3 { 3 } else { 1 },
                0,
                if grade == 1 { 60 } else { 360 },
            )
        } else {
            let interval = if state == 1 || state == 3 {
                s * if grade == 4 { 1.35 } else { 1.0 }
            } else {
                stability
            };
            let minimum = match (grade, state) {
                (4, 0) => 4,
                (4, 1 | 3) => 2,
                _ => 1,
            };
            let mut days = (interval.min(3_650_000.0).round() as i64).max(minimum);
            if state == 2 {
                days = days.max(previous + 1);
            }
            previous = days;
            (2, days, days * 86400)
        };
        result.push(json!({
            "state": next, "due_at": now + seconds, "stability": stability.max(0.01),
            "difficulty": difficulty.clamp(1.0, 10.0), "elapsed_days": elapsed, "scheduled_days": days,
            "reps": int(c, "reps") + 1, "lapses": int(c, "lapses") + i64::from(state == 2 && grade == 1),
            "learning_step": 0, "last_review_at": now, "updated_at": now
        }));
    }
    result
}
pub fn intervals(c: &J, now: i64) -> J {
    interval_labels(&outcomes(c, now), now)
}
pub(crate) fn interval_labels(choices: &[J], now: i64) -> J {
    let labels: Vec<_> = choices
        .iter()
        .map(|s| match int(s, "scheduled_days") {
            0 => format!("{}m", ((int(s, "due_at") - now) / 60).max(1)),
            n if n >= 365 => format!("{:.1}y", n as f64 / 365.0),
            n if n >= 31 => format!("{:.1}mo", n as f64 / 30.0),
            n => format!("{n}d"),
        })
        .collect();
    let mut out = json!({});
    for (i, label) in labels.iter().enumerate() {
        out[(i + 1).to_string()] = json!(if int(&choices[i], "scheduled_days") > 0
            && labels.iter().filter(|v| *v == label).count() > 1
        {
            format!("{}d", choices[i]["scheduled_days"])
        } else {
            label.clone()
        });
    }
    out
}
