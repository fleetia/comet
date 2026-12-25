use super::{boolean, capacity, date, missing, new_id, string, time, DiaryState, Result};
use chrono::{Datelike, Local, NaiveDate};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Habit {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) description: String,
    pub(super) color: String,
    pub(super) weekdays: Vec<u32>,
    pub(super) weekly_goal: u32,
    pub(super) mode: String,
    pub(super) target: u32,
    pub(super) start_date: String,
    pub(super) reminder_time: Option<String>,
    pub(super) archived: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct HabitCheck {
    pub(super) habit_id: String,
    pub(super) date: String,
    pub(super) status: String,
    pub(super) count: u32,
}

pub(super) fn record_moment(
    db: &Connection,
    before: &DiaryState,
    after: &DiaryState,
    input: &Value,
    present: &[String],
    at: i64,
) -> Result<()> {
    let Some(today) = chrono::DateTime::from_timestamp_millis(at)
        .map(|time| time.with_timezone(&Local).date_naive())
    else {
        return Ok(());
    };
    let Some(id) = input["habitId"].as_str() else {
        return Ok(());
    };
    let today_string = today.format("%Y-%m-%d").to_string();
    if input["date"].as_str() != Some(today_string.as_str()) {
        return Ok(());
    }
    let Some(habit) = after.habits.iter().find(|habit| habit.id == id) else {
        return Ok(());
    };
    if !habit.weekdays.contains(&today.weekday().num_days_from_sunday()) {
        return Ok(());
    }
    let complete = |check: &HabitCheck| {
        check.habit_id == id && check.status == "done"
            && (habit.mode == "check" || check.count >= habit.target)
    };
    if before.habit_checks.iter().any(|check| check.date == today_string && complete(check)) {
        return Ok(());
    }
    let completed_dates: std::collections::HashSet<&str> = after.habit_checks.iter()
        .filter(|check| complete(check))
        .map(|check| check.date.as_str())
        .collect();
    if !completed_dates.contains(today_string.as_str()) {
        return Ok(());
    }
    let weekly = (habit.weekly_goal as usize) < habit.weekdays.len();
    let streak = if weekly {
        let (count, run) = weekly_streak(habit, &completed_dates, today);
        if count < habit.weekly_goal || ![4, 12, 26].contains(&run) {
            return Ok(());
        }
        run
    } else {
        let run = daily_streak(habit, &completed_dates, today);
        if ![7, 30, 100].contains(&run) {
            return Ok(());
        }
        run
    };
    let Some(user) = crate::store::current_user(db)? else {
        return Ok(());
    };
    let key = if weekly {
        // A weekly milestone is a one-time achievement, even after a reset or a backfill.
        format!("moment-seen:habit-week-streak:{}:{id}:{streak}", user.id)
    } else {
        format!("moment-seen:habit-streak:{}:{id}:{today_string}", user.id)
    };
    let mark_seen = || {
        db.execute("INSERT OR IGNORE INTO kv(key,value) VALUES(?1,'true')", [&key])
            .map_err(super::err)
    };
    if weekly {
        if db.query_row("SELECT EXISTS(SELECT 1 FROM kv WHERE key=?1)", [&key], |row| row.get::<_, bool>(0)).map_err(super::err)? {
            return Ok(());
        }
    } else if mark_seen()? == 0 {
        return Ok(());
    }
    let unit = if weekly { "주" } else { "일" };
    let summary = format!("‘{}’ {streak}{unit} 연속", habit.title);
    let mut saved = false;
    for character in present {
        saved |= crate::store::insert_moment(
            db,
            character,
            &user.id,
            "habit-streak",
            &summary,
            at,
            Some(id),
            if weekly { serde_json::json!({"habitId":id,"streak":streak,"unit":"week"}) } else { serde_json::json!({"habitId":id,"streak":streak}) },
            None,
            None,
        )?;
    }
    if weekly && saved {
        mark_seen()?;
    }
    Ok(())
}

fn daily_streak(habit: &Habit, completed_dates: &std::collections::HashSet<&str>, today: NaiveDate) -> u32 {
    let mut day = today;
    let mut streak = 0;
    loop {
        let date = day.format("%Y-%m-%d").to_string();
        if date < habit.start_date {
            break;
        }
        if habit
            .weekdays
            .contains(&day.weekday().num_days_from_sunday())
        {
            if !completed_dates.contains(date.as_str()) {
                break;
            }
            streak += 1;
            if streak > 100 {
                break;
            }
        }
        let Some(previous) = day.pred_opt() else {
            break;
        };
        day = previous;
    }
    streak
}

// Monday is the same local-calendar anchor used by Planner.periodAnchor("week").
fn weekly_streak(habit: &Habit, completed: &std::collections::HashSet<&str>, as_of: NaiveDate) -> (u32, u32) {
    let monday = |d: NaiveDate| d.checked_sub_days(chrono::Days::new(d.weekday().num_days_from_monday().into()));
    let Some(anchor) = monday(as_of) else { return (0, 0) };
    let mut counts = std::collections::HashMap::new();
    for &key in completed {
        if key < habit.start_date.as_str() { continue; }
        let Ok(day) = NaiveDate::parse_from_str(key, "%Y-%m-%d") else { continue };
        if day > as_of || !habit.weekdays.contains(&day.weekday().num_days_from_sunday()) { continue; }
        if let Some(week) = monday(day) { *counts.entry(week).or_insert(0u32) += 1; }
    }
    let current = counts.get(&anchor).copied().unwrap_or(0);
    let mut week = if current >= habit.weekly_goal { Some(anchor) } else { anchor.checked_sub_days(chrono::Days::new(7)) };
    let mut streak = 0;
    while let Some(date) = week {
        if counts.get(&date).copied().unwrap_or(0) < habit.weekly_goal { break; }
        streak += 1;
        week = date.checked_sub_days(chrono::Days::new(7));
    }
    (current, streak)
}

fn number(input: &Value, key: &str, min: u32, max: u32) -> Result<u32> {
    input[key]
        .as_u64()
        .filter(|value| *value >= u64::from(min) && *value <= u64::from(max))
        .map(|value| value as u32)
        .ok_or_else(|| format!("{key} 값은 {min}–{max} 사이의 정수여야 해요."))
}

fn fields(input: &Value, id: String, archived: bool) -> Result<Habit> {
    let mut weekdays = input["weekdays"]
        .as_array()
        .filter(|values| !values.is_empty() && values.len() <= 7)
        .ok_or("반복 요일을 하나 이상 선택해 주세요.")?
        .iter()
        .map(|value| {
            value
                .as_u64()
                .filter(|day| *day <= 6)
                .map(|day| day as u32)
                .ok_or("반복 요일이 올바르지 않아요.")
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    weekdays.sort_unstable();
    weekdays.dedup();
    let weekly_goal = number(input, "weeklyGoal", 1, weekdays.len() as u32)?;
    let color = string(input, "color", 20, true)?;
    if ![
        "work", "record", "life", "exercise", "rest", "focus", "comet", "google",
    ]
    .contains(&color.as_str())
    {
        return Err("습관 색상이 올바르지 않아요.".into());
    }
    let mode = string(input, "mode", 20, true)?;
    if !["check", "count"].contains(&mode.as_str()) {
        return Err("기록 방식이 올바르지 않아요.".into());
    }
    let target = number(input, "target", 1, 10000)?;
    if mode == "check" && target != 1 {
        return Err("완료 기록의 하루 목표는 1이어야 해요.".into());
    }
    Ok(Habit {
        id,
        title: string(input, "title", 200, true)?,
        description: string(input, "description", 1000, false)?,
        color,
        weekdays,
        weekly_goal,
        mode,
        target,
        start_date: date(string(input, "startDate", 10, true)?)?,
        reminder_time: time(input, "reminderTime")?,
        archived,
    })
}

pub(super) fn mutate(state: &mut DiaryState, action: &str, input: &Value) -> Result<()> {
    match action {
        "habit-create" => {
            capacity(state.habits.len(), 500)?;
            let habit = fields(input, new_id(), false)?;
            state.habits.push(habit);
        }
        "habit-update" | "habit-delete" | "habit-archive" => {
            let id = string(input, "id", 200, true)?;
            let at = state
                .habits
                .iter()
                .position(|habit| habit.id == id)
                .ok_or_else(missing)?;
            if let Some(expected) = input.get("expectedHabit") {
                let actual = serde_json::to_value(&state.habits[at]).map_err(super::err)?;
                if expected != &actual {
                    return Err(
                        "이 습관이 다른 곳에서 바뀌었어요. 최신 내용을 확인해 주세요.".into(),
                    );
                }
            }
            match action {
                "habit-delete" => {
                    state.habits.remove(at);
                    state.habit_checks.retain(|check| check.habit_id != id);
                }
                "habit-archive" => state.habits[at].archived = boolean(input, "archived", true)?,
                _ => state.habits[at] = fields(input, id, state.habits[at].archived)?,
            }
        }
        "habit-check" => {
            let id = string(input, "habitId", 200, true)?;
            let selected_date = date(string(input, "date", 10, true)?)?;
            let habit = state
                .habits
                .iter()
                .find(|habit| habit.id == id)
                .ok_or_else(missing)?;
            if habit.archived {
                return Err("보관한 습관은 꺼낸 뒤 기록해 주세요.".into());
            }
            if selected_date > Local::now().format("%Y-%m-%d").to_string() {
                return Err("미래 날짜에는 습관을 기록할 수 없어요.".into());
            }
            let at = state
                .habit_checks
                .iter()
                .position(|check| check.habit_id == id && check.date == selected_date);
            if let Some(expected) = input.get("expectedCheck") {
                let actual = at
                    .map(|at| serde_json::to_value(&state.habit_checks[at]))
                    .transpose()
                    .map_err(super::err)?
                    .unwrap_or(Value::Null);
                if expected != &actual {
                    return Err(
                        "이 날짜의 기록이 다른 곳에서 바뀌었어요. 다시 확인해 주세요.".into(),
                    );
                }
            }
            let status = string(input, "status", 20, true)?;
            if status == "clear" {
                if let Some(at) = at {
                    state.habit_checks.remove(at);
                }
                return Ok(());
            }
            if !["done", "missed"].contains(&status.as_str()) {
                return Err("습관 완료 상태가 올바르지 않아요.".into());
            }
            if selected_date < habit.start_date && at.is_none() {
                return Err("습관 시작일 이전에는 새 기록을 남길 수 없어요.".into());
            }
            if at.is_none()
                && !habit.weekdays.contains(
                    &NaiveDate::parse_from_str(&selected_date, "%Y-%m-%d")
                        .map_err(super::err)?
                        .weekday()
                        .num_days_from_sunday(),
                )
            {
                return Err("반복 요일에만 새 기록을 남길 수 있어요.".into());
            }
            let count = if status == "missed" {
                0
            } else if habit.mode == "check" {
                1
            } else {
                number(input, "count", 1, 10000)?
            };
            let entry = HabitCheck {
                habit_id: id,
                date: selected_date,
                status,
                count,
            };
            if let Some(at) = at {
                state.habit_checks[at] = entry;
            } else {
                capacity(state.habit_checks.len(), 200000)?;
                state.habit_checks.push(entry);
            }
        }
        "habit-settings" => {
            state.habit_feedback_enabled = boolean(input, "feedbackEnabled", false)?
        }
        _ => return Err("지원하지 않는 습관 작업이에요.".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn definition() -> Value {
        json!({"title":"독서 30분","description":"  원문\n메모  ","color":"comet","weekdays":[1,3,5],"weeklyGoal":3,"mode":"check","target":1,"startDate":"2026-01-01","reminderTime":"21:00"})
    }

    #[test]
    fn weekly_streak_matches_the_planner_fixtures() {
        let fixture: Value = serde_json::from_str(include_str!("../../../src/widgets/Planner/__fixtures__/weekly-habit.json")).unwrap();
        let mut input = definition();
        for key in ["startDate", "weekdays", "weeklyGoal"] { input[key] = fixture[key].clone(); }
        let habit = fields(&input, "test".into(), false).unwrap();
        let dates = fixture["dates"].as_array().unwrap().iter().map(|d| d.as_str().unwrap()).collect();
        for row in fixture["observations"].as_array().unwrap() {
            let as_of = NaiveDate::parse_from_str(row[0].as_str().unwrap(), "%Y-%m-%d").unwrap();
            assert_eq!(weekly_streak(&habit, &dates, as_of), (row[1].as_u64().unwrap() as u32, row[2].as_u64().unwrap() as u32));
        }
    }

    #[test]
    fn weekly_rewards_once_per_habit_even_after_unchecking_replay_and_backfill() {
        use chrono::TimeZone;
        let db = crate::store::open(std::path::Path::new(":memory:")).unwrap();
        crate::store::set_user_name(&db, "테스트", 1).unwrap();
        let mut input = definition();
        input["startDate"] = json!("2025-01-06");
        input["weeklyGoal"] = json!(1);
        let habit = fields(&input, "sample".into(), false).unwrap();
        let mut state = DiaryState { habits: vec![habit], ..Default::default() };
        let start = NaiveDate::from_ymd_opt(2025, 1, 6).unwrap();
        for week in 0..58 {
            if week == 27 { continue; } // start a second streak after the first 26 weeks
            let day = start + chrono::Days::new(7 * week);
            let date = day.to_string();
            let ts = Local.from_local_datetime(&day.and_hms_opt(12, 0, 0).unwrap()).single().unwrap().timestamp_millis();
            let before = state.clone();
            state.habit_checks.push(HabitCheck {habit_id:"sample".into(), date:date.clone(), status:"done".into(), count:1});
            let input = json!({"habitId":"sample","date":date});
            let present = vec!["buddy".into()];
            record_moment(&db, &before, &state, &input, &present, ts).unwrap();
            record_moment(&db, &before, &state, &input, &present, ts).unwrap(); // undo and recheck
            record_moment(&db, &before, &state, &input, &present, ts + 86400000).unwrap(); // backfill
        }
        let mut stmt = db.prepare("SELECT summary FROM moment_events WHERE event='habit-streak' ORDER BY created_at").unwrap();
        let summaries = stmt.query_map([], |row| row.get::<_, String>(0)).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert_eq!(summaries, [4, 12, 26].map(|n| format!("‘독서 30분’ {n}주 연속")));
    }

    #[test]
    fn weekly_reward_retries_without_friends_at_cap_and_after_backfill() {
        use chrono::TimeZone;
        for reason in ["empty", "cap", "backfill"] {
            let db = crate::store::open(std::path::Path::new(":memory:")).unwrap();
            crate::store::set_user_name(&db, "테스트", 1).unwrap();
            let user = crate::store::current_user(&db).unwrap().unwrap();
            let mut input = definition();
            input["startDate"] = json!("2025-01-06");
            input["weeklyGoal"] = json!(1);
            let mut state = DiaryState {
                habits: vec![fields(&input, "sample".into(), false).unwrap()],
                ..Default::default()
            };
            let timestamp = |date: &str| {
                Local.from_local_datetime(&NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .unwrap().and_hms_opt(12, 0, 0).unwrap())
                    .single().unwrap().timestamp_millis()
            };
            let present = vec!["buddy".into()];
            let mut check = |date: &str, now: &str, friends: &[String]| {
                let before = state.clone();
                state.habit_checks.push(HabitCheck {
                    habit_id: "sample".into(), date: date.into(), status: "done".into(), count: 1,
                });
                record_moment(&db, &before, &state, &json!({"habitId":"sample","date":date}), friends, timestamp(now)).unwrap();
            };
            let received = || db.query_row("SELECT COUNT(*) FROM moment_events WHERE event='habit-streak'", [], |r| r.get::<_, u32>(0)).unwrap();
            check("2025-01-06", "2025-01-06", &present);
            check("2025-01-13", "2025-01-13", &present);
            if reason != "backfill" {
                check("2025-01-20", "2025-01-20", &present);
            }
            if reason == "cap" {
                for n in 0..3 {
                    assert!(crate::store::insert_moment(&db, "buddy", &user.id, "test", "합성", timestamp("2025-01-27"), Some(&n.to_string()), Value::Null, None, None).unwrap());
                }
            }
            check("2025-01-27", "2025-01-27", if reason == "empty" { &[] } else { &present });
            if reason == "backfill" {
                check("2025-01-20", "2025-01-27", &present);
            }
            assert_eq!(received(), 0, "{reason}");
            check("2025-01-29", "2025-01-29", &present);
            check("2025-01-31", "2025-01-31", &present);
            assert_eq!(received(), 1, "{reason}");
        }
    }

    #[test]
    fn habit_storage_keeps_history_through_edits_archive_and_reload() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        super::super::initialize(&db).unwrap();
        let created = super::super::update(&db, 0, "habit-create", &definition()).unwrap();
        let habit = &created.habits[0];
        let checked = super::super::update(
            &db,
            created.revision,
            "habit-check",
            &json!({"habitId":habit.id,"date":"2026-01-02","status":"done","expectedCheck":null}),
        )
        .unwrap();
        let mut edit = definition();
        edit["id"] = json!(habit.id);
        edit["expectedHabit"] = json!(habit);
        edit["title"] = json!("독서 20분");
        let edited = super::super::update(&db, checked.revision, "habit-update", &edit).unwrap();
        assert_eq!(edited.habit_checks, checked.habit_checks);
        assert_eq!(edited.habits[0].description, "  원문\n메모  ");
        let archived = super::super::update(
            &db,
            edited.revision,
            "habit-archive",
            &json!({"id":habit.id,"archived":true}),
        )
        .unwrap();
        assert_eq!(super::super::read(&db).unwrap(), archived);
        assert_eq!(archived.habit_checks, checked.habit_checks);
        assert!(super::super::update(
            &db,
            archived.revision,
            "habit-check",
            &json!({"habitId":habit.id,"date":"2026-01-02","status":"clear"})
        )
        .is_err());
        let deleted = super::super::update(
            &db,
            archived.revision,
            "habit-delete",
            &json!({"id":habit.id}),
        )
        .unwrap();
        assert!(deleted.habits.is_empty());
        assert!(deleted.habit_checks.is_empty());
    }

    #[test]
    fn stale_counts_and_invalid_definitions_never_overwrite_saved_data() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        super::super::initialize(&db).unwrap();
        let mut input = definition();
        input["mode"] = json!("count");
        input["target"] = json!(8);
        let created = super::super::update(&db, 0, "habit-create", &input).unwrap();
        let habit = &created.habits[0];
        let check = json!({"habitId":habit.id,"date":"2026-01-02","status":"done","count":3,"expectedCheck":null});
        let saved = super::super::update(&db, created.revision, "habit-check", &check).unwrap();
        assert!(super::super::update(&db, saved.revision, "habit-check", &check).is_err());
        for invalid in [
            json!({"weekdays":[]}),
            json!({"target":0}),
            json!({"weeklyGoal":8}),
            json!({"reminderTime":"25:90"}),
            json!({"mode":"other"}),
            json!({"startDate":"2026-02-30"}),
        ] {
            let mut definition = input.clone();
            for (key, value) in invalid.as_object().unwrap() {
                definition[key] = value.clone();
            }
            assert!(
                super::super::update(&db, saved.revision, "habit-create", &definition).is_err()
            );
            assert_eq!(super::super::read(&db).unwrap(), saved);
        }
        assert!(super::super::update(
            &db,
            saved.revision,
            "habit-check",
            &json!({"habitId":habit.id,"date":"9999-01-01","status":"done","count":1})
        )
        .is_err());
        let cleared = super::super::update(&db, saved.revision, "habit-check", &json!({"habitId":habit.id,"date":"2026-01-02","status":"clear","expectedCheck":saved.habit_checks[0]})).unwrap();
        assert!(cleared.habit_checks.is_empty());
    }
}
