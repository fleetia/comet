use super::{EventDraft, WidgetEffect, WidgetEvent, WidgetInstance, WidgetRequest, WidgetSnapshot};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

type Result<T> = std::result::Result<T, String>;
mod todo_delete;

type RefreshCandidate = (String, i64, Option<i64>, bool);
fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS widget_instances(
id TEXT PRIMARY KEY,kind TEXT UNIQUE NOT NULL,version INTEGER NOT NULL,
installed INTEGER NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL,
data TEXT NOT NULL,error TEXT);
CREATE TABLE IF NOT EXISTS widget_requests(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS todo_delete_undo(
instance_id TEXT PRIMARY KEY, undo_key TEXT NOT NULL, expires INTEGER NOT NULL, receipt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS widget_request_results(request_id TEXT PRIMARY KEY,created_id TEXT);
CREATE TABLE IF NOT EXISTS widget_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,
id TEXT UNIQUE NOT NULL,instance_id TEXT NOT NULL,data TEXT NOT NULL,pending INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS widget_journal(event_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS widget_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS widget_music_preference_delete AFTER DELETE ON widget_instances BEGIN
DELETE FROM widget_preferences WHERE key='music-launch:' || OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS widget_tool_preference_delete AFTER DELETE ON widget_instances BEGIN
DELETE FROM widget_preferences WHERE key IN ('tool-position:' || OLD.id, 'tool-focus:' || OLD.id);
END;
CREATE TABLE IF NOT EXISTS weather_history(day TEXT NOT NULL,lat REAL NOT NULL,lon REAL NOT NULL,code INTEGER NOT NULL,tMax REAL NOT NULL,tMin REAL NOT NULL,tObserved REAL,source TEXT NOT NULL DEFAULT 'live',PRIMARY KEY(day,lat,lon));
CREATE TABLE IF NOT EXISTS character_touches(character_id TEXT NOT NULL,user_id TEXT NOT NULL,action TEXT NOT NULL,count INTEGER NOT NULL,last_at INTEGER NOT NULL,PRIMARY KEY(character_id,user_id,action));
CREATE TABLE IF NOT EXISTS character_touch_events(character_id TEXT NOT NULL,user_id TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS character_touch_events_lookup ON character_touch_events(character_id,user_id,created_at);
CREATE INDEX IF NOT EXISTS character_touch_events_expiry ON character_touch_events(created_at);

CREATE TABLE IF NOT EXISTS desktop_toy_results(id TEXT PRIMARY KEY,widget_id TEXT NOT NULL,kind TEXT NOT NULL,created_at INTEGER NOT NULL,data TEXT NOT NULL);",
    )
    .map_err(err)?;
    retire_removed_widgets(db)?;
    let tx = db.unchecked_transaction().map_err(err)?;
    let package_migration_done = tx
        .query_row(
            "SELECT 1 FROM widget_preferences WHERE key='package-init-migration-v1'",
            [],
            |_| Ok(()),
        )
        .optional()
        .map_err(err)?
        .is_some();
    for manifest in super::catalog()? {
        let existing = tx
            .query_row(
                "SELECT id,installed,enabled FROM widget_instances WHERE kind=?1",
                [&manifest.id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, bool>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(err)?;
        if let Some((id, installed, enabled)) = existing {
            if !installed || !package_migration_done {
                tx.execute(
                    "INSERT OR IGNORE INTO widget_preferences(key,value) VALUES(?1,'1')",
                    [format!("package-init:{id}")],
                )
                .map_err(err)?;
            }
            if !installed || !enabled {
                tx.execute(
                    "INSERT OR REPLACE INTO widget_preferences(key,value) VALUES(?1,'1')",
                    [format!("widget-migrated:{id}")],
                )
                .map_err(err)?;
            }
            if !enabled {
                tx.execute(
                    "INSERT OR IGNORE INTO widget_preferences(key,value) VALUES(?1,'0')",
                    [format!("reaction:{id}")],
                )
                .map_err(err)?;
            }
            if manifest.id == "plant" && !enabled {
                tx.execute(
                    "UPDATE widget_instances SET data=json_set(data,'$.updatedAt',?1) WHERE id=?2",
                    params![chrono::Utc::now().timestamp_millis(), id],
                )
                .map_err(err)?;
            }
            tx.execute(
                "UPDATE widget_instances SET installed=1,enabled=1 WHERE id=?1",
                [id],
            )
            .map_err(err)?;
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO widget_instances VALUES(?1,?2,?3,1,1,0,?4,NULL)",
                params![
                    id,
                    manifest.id,
                    manifest.version,
                    serde_json::to_string(&super::initial(&manifest.id)?).map_err(err)?
                ],
            )
            .map_err(err)?;
            tx.execute(
                "INSERT INTO widget_preferences(key,value) VALUES(?1,'1')",
                [format!("package-init:{id}")],
            )
            .map_err(err)?;
            tx.execute(
                "INSERT INTO widget_preferences(key,value) VALUES(?1,'1')",
                [format!("widget-migrated:{id}")],
            )
            .map_err(err)?;
        }
    }
    tx.execute(
        "INSERT OR IGNORE INTO widget_preferences(key,value) VALUES('package-init-migration-v1','1')",
        [],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    super::backgrounds::initialize(db)
}

pub(crate) fn read_tool_position(db: &Connection, id: &str) -> Result<Option<super::desktop::Point>> {
    let value: Option<String> = db.query_row(
        "SELECT value FROM widget_preferences WHERE key=?1",
        [format!("tool-position:{id}")],
        |row| row.get(0),
    ).optional().map_err(err)?;
    Ok(value.and_then(|value| serde_json::from_str::<super::desktop::Point>(&value).ok())
        .filter(|point| point.x.is_finite() && point.y.is_finite()))
}

pub(crate) fn save_tool_position(db: &Connection, id: &str, x: f64, y: f64) -> Result<()> {
    let value = serde_json::to_string(&super::desktop::Point { x, y }).map_err(err)?;
    db.execute("INSERT INTO widget_preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![format!("tool-position:{id}"), value]).map_err(err)?;
    Ok(())
}

pub(crate) fn read_tool_focus(db: &Connection, id: &str) -> Result<(bool, bool)> {
    let value: Option<String> = db.query_row(
        "SELECT value FROM widget_preferences WHERE key=?1",
        [format!("tool-focus:{id}")],
        |row| row.get(0),
    ).optional().map_err(err)?;
    Ok(value.and_then(|value| serde_json::from_str::<(bool, bool)>(&value).ok()).unwrap_or((true, false)))
}

pub(crate) fn save_tool_focus(db: &Connection, id: &str, expanded: bool, collapsed: bool) -> Result<()> {
    let value = serde_json::to_string(&(expanded, collapsed)).map_err(err)?;
    db.execute("INSERT INTO widget_preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![format!("tool-focus:{id}"), value]).map_err(err)?;
    Ok(())
}

#[derive(Default, serde::Serialize)]
pub(crate) struct CharacterTouches {
    pub total: i64,
    pub stroke: i64,
    pub poke: i64,
    pub cheek: i64,
    pub snack: i64,
    pub today: i64,
}

pub(crate) fn character_touches(db: &Connection, character_id: &str, now: i64) -> Result<CharacterTouches> {
    use chrono::TimeZone;
    let user_id = crate::store::active_user_id(db)?;
    let mut counts = CharacterTouches::default();
    let mut statement = db.prepare("SELECT action,count FROM character_touches WHERE character_id=?1 AND user_id=?2").map_err(err)?;
    let rows = statement.query_map(params![character_id, user_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))).map_err(err)?;
    for row in rows {
        let (action, count) = row.map_err(err)?;
        counts.total += count;
        match action.as_str() {
            "stroke" => counts.stroke = count,
            "poke" => counts.poke = count,
            "cheek-grab" => counts.cheek = count,
            "snack" => counts.snack = count,
            _ => {}
        }
    }
    let today = chrono::Local.timestamp_millis_opt(now).single().ok_or("시각이 올바르지 않아요.")?.date_naive();
    // UTC timestamps let today's count follow the device timezone even after it changes.
    let mut statement = db.prepare("SELECT created_at FROM character_touch_events WHERE character_id=?1 AND user_id=?2 AND created_at>=?3 AND created_at<=?4").map_err(err)?;
    let rows = statement.query_map(params![character_id, user_id, now.saturating_sub(172_800_000), now.saturating_add(172_800_000)], |row| row.get::<_, i64>(0)).map_err(err)?;
    for row in rows {
        if chrono::Local.timestamp_millis_opt(row.map_err(err)?).single().is_some_and(|at| at.date_naive() == today) {
            counts.today += 1;
        }
    }
    Ok(counts)
}

fn retire_removed_widgets(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    for kind in super::RETIRED_KINDS {
        tx.execute(
            "UPDATE widget_instances SET installed=0,enabled=0,revision=revision+1,error=NULL WHERE kind=?1 AND (installed=1 OR enabled=1)",
            [kind],
        ).map_err(err)?;
        tx.execute(
            "UPDATE widget_events SET pending=0 WHERE instance_id IN (SELECT id FROM widget_instances WHERE kind=?1)",
            [kind],
        ).map_err(err)?;
    }
    tx.commit().map_err(err)
}

pub fn bump_revision(db: &Connection, id: &str, expected_revision: i64) -> Result<WidgetInstance> {
    let mut instance = get(db, id)?;
    if super::is_retired(&instance.kind) || instance.revision != expected_revision {
        return Err(
            "다른 화면에서 위젯이 변경됐어요. 최신 상태를 확인하고 다시 시도해 주세요.".into(),
        );
    }
    instance.revision += 1;
    put(db, &instance)?;
    Ok(instance)
}

pub fn instances(db: &Connection) -> Result<Vec<WidgetInstance>> {
    let mut statement = db
        .prepare("SELECT id,kind,version,revision,data,error FROM widget_instances ORDER BY rowid")
        .map_err(err)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, u32>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(err)?;
    rows.map(|row| {
        let (id, kind, version, revision, data, error) = row.map_err(err)?;
        Ok(WidgetInstance {
            id,
            kind,
            version,
            revision,
            data: serde_json::from_str(&data).map_err(err)?,
            error,
        })
    })
    .collect::<Result<Vec<_>>>()
    .map(|instances| {
        instances
            .into_iter()
            .filter(|instance| !super::is_retired(&instance.kind))
            .collect()
    })
}

pub(crate) fn refresh_candidates(db: &Connection, now: i64) -> Result<Vec<RefreshCandidate>> {
    let mut statement = db.prepare(
        "WITH candidates AS (SELECT rowid, id, revision, data,
        ((kind IN ('weather','music','device') AND json_extract(data,'$.configured') = 1
          AND COALESCE(json_extract(data,'$.status'),'') != 'auth-error'
          AND (kind='weather' OR (COALESCE(json_extract(data,'$.status'),'') NOT IN ('permission-needed','unsupported')
            AND COALESCE(json_extract(data,'$.failureCount'),0) < 5))
          AND (COALESCE(json_extract(data,'$.nextRefreshAt'),0) <= ?1
            OR json_extract(data,'$.status') = 'syncing'
            OR (kind='weather' AND json_extract(data,'$.nextRefreshAt') = 9223372036854775807)))
        OR (kind='calendar' AND EXISTS (
          SELECT 1 FROM json_each(data,'$.connections') AS c
          WHERE COALESCE(json_extract(c.value,'$.status'),'') != 'auth-error'
            AND (json_extract(c.value,'$.status') = 'syncing'
              OR COALESCE(json_extract(c.value,'$.nextRefreshAt'),0) <= ?1
              OR json_extract(c.value,'$.nextRefreshAt') = 9223372036854775807)))) AS due,
        (kind='music' AND json_extract(data,'$.configured') = 1
          AND json_extract(data,'$.status')='offline'
          AND (json_extract(data,'$.config.provider')='spicetify'
            OR (json_extract(data,'$.config.provider')='auto'
              AND json_type(data,'$.config.allowedProviders')='array'
              AND EXISTS (SELECT 1 FROM json_each(data,'$.config.allowedProviders') AS p WHERE p.value='spotify')))) AS reconnect
        FROM widget_instances)
        SELECT id, revision, CASE WHEN json_type(data,'$.observation.observedAt') = 'integer'
          THEN json_extract(data,'$.observation.observedAt') END, NOT COALESCE(due, 0)
        FROM candidates WHERE due OR reconnect
        ORDER BY rowid"
    ).map_err(err)?;
    let rows = statement.query_map([now], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).map_err(err)?;
    rows.map(|row| row.map_err(err)).collect()
}

pub(crate) fn installed_and_enabled(db: &Connection, id: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM widget_instances WHERE id=?1 AND installed=1 AND enabled=1)",
        [id],
        |row| row.get(0),
    ).map_err(err)
}

pub fn get(db: &Connection, id: &str) -> Result<WidgetInstance> {
    instances(db)?
        .into_iter()
        .find(|instance| instance.id == id)
        .ok_or_else(|| "위젯을 찾지 못했어요.".into())
}

pub(super) fn put(db: &Connection, instance: &WidgetInstance) -> Result<()> {
    db.execute(
        "INSERT INTO widget_instances VALUES(?1,?2,?3,1,1,?4,?5,?6)
ON CONFLICT(id) DO UPDATE SET version=excluded.version,installed=excluded.installed,
enabled=excluded.enabled,revision=excluded.revision,data=excluded.data,error=excluded.error",
        params![
            instance.id,
            instance.kind,
            instance.version,
            instance.revision,
            serde_json::to_string(&instance.data).map_err(err)?,
            instance.error
        ],
    )
    .map_err(err)?;
    Ok(())
}

pub fn snapshot(db: &Connection) -> Result<WidgetSnapshot> {
    let all = instances(db)?;
    Ok(WidgetSnapshot {
        catalog: super::catalog()?,
        widgets: all
            .iter()
            .filter(|instance| !super::is_retired(&instance.kind))
            .cloned()
            .map(|instance| {
                let background_updated_at = super::backgrounds::info(db, &instance.id)?
                    .map(|background| background.updated_at);
                let reaction = reaction_enabled(db, &instance.id)?;
                let mut view =
                    super::project_with_background(instance, &all, background_updated_at)?;
                view.reaction = reaction;
                Ok(view)
            })
            .collect::<Result<_>>()?,
        onboarding_done: db
            .query_row(
                "SELECT value FROM widget_preferences WHERE key='onboarding'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(err)?
            .as_deref()
            == Some("done"),
    })
}

fn package_path(directory: &Path, kind: &str) -> Result<std::path::PathBuf> {
    super::manifest(kind)?;
    let root = directory.join("widgets");
    if let Ok(metadata) = root.symlink_metadata() {
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("위젯 저장 폴더에 연결 파일을 사용할 수 없어요.".into());
        }
    }
    let path = root.join(kind);
    if let Ok(metadata) = path.symlink_metadata() {
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("위젯 저장 폴더에 연결 파일이나 일반 파일을 사용할 수 없어요.".into());
        }
    }
    Ok(path)
}

fn write_package(path: &Path, kind: &str) -> Result<()> {
    std::fs::create_dir_all(path).map_err(err)?;
    if path
        .symlink_metadata()
        .map_err(err)?
        .file_type()
        .is_symlink()
    {
        return Err("위젯 저장 폴더에 연결 파일을 사용할 수 없어요.".into());
    }
    let content = serde_json::to_vec(&super::manifest(kind)?).map_err(err)?;
    let temporary = path.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    use std::io::Write;
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(err)?;
        file.write_all(&content).map_err(err)?;
        file.sync_all().map_err(err)?;
        std::fs::rename(&temporary, path.join("manifest.json")).map_err(err)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn suspend(instance: &mut WidgetInstance, now: i64, restarting: bool) -> Result<()> {
    match instance.kind.as_str() {
        "focus-timer" if instance.data["status"] == "running" => {
            instance.data = super::planning::suspend_timer(&instance.data, now, restarting)?;
        }
        "ball" | "paper-plane" => {
            instance.data["moving"] = json!(false);
            instance.data["flying"] = json!(false);
            instance.data["lastAt"] = json!(now);
        }
        "fishing" => {
            instance.data["phase"] = json!("idle");
        }
        "pet" => {
            instance.data["food"] = Value::Null;
            instance.data["lastAt"] = json!(now);
        }
        "plant" => {
            instance.data["updatedAt"] = json!(now);
        }
        _ => {}
    }
    Ok(())
}

pub fn verify_packages(db: &Connection, directory: &Path) -> Result<()> {
    retire_removed_widgets(db)?;
    for mut instance in instances(db)?
        .into_iter()
        .filter(|entry| !super::is_retired(&entry.kind))
    {
        let pending_key = format!("package-init:{}", instance.id);
        let pending = db
            .query_row(
                "SELECT 1 FROM widget_preferences WHERE key=?1",
                [&pending_key],
                |_| Ok(()),
            )
            .optional()
            .map_err(err)?
            .is_some();
        if pending {
            let prepared = (|| -> Result<()> {
                let path = package_path(directory, &instance.kind)?;
                write_package(&path, &instance.kind)?;
                Ok(())
            })();
            if prepared.is_ok() {
                db.execute(
                    "DELETE FROM widget_preferences WHERE key=?1",
                    [&pending_key],
                )
                .map_err(err)?;
            }
        }
        let valid = (|| -> Result<bool> {
            let path = package_path(directory, &instance.kind)?;
            let mut definition = super::manifest(&instance.kind)?;
            let expected = serde_json::to_vec(&definition).map_err(err)?;
            let previous = if instance.kind == "paper-plane" {
                definition.description = "드래그로 날리고 비행 기록을 남겨요".into();
                Some(serde_json::to_vec(&definition).map_err(err)?)
            } else if instance.kind == "preparation" {
                definition.description = "일정별 체크리스트와 자료 링크".into();
                definition.required = vec!["calendar".into()];
                Some(serde_json::to_vec(&definition).map_err(err)?)
            } else {
                None
            };
            let manifest = path.join("manifest.json");
            if !manifest.symlink_metadata().is_ok_and(|metadata| {
                metadata.is_file()
                    && !metadata.file_type().is_symlink()
                    && (metadata.len() == expected.len() as u64
                        || previous
                            .as_ref()
                            .is_some_and(|bytes| metadata.len() == bytes.len() as u64))
            }) {
                return Ok(false);
            }
            let installed = std::fs::read(manifest).map_err(err)?;
            if installed == expected {
                return Ok(true);
            }
            if previous.as_ref() == Some(&installed) {
                write_package(&path, &instance.kind)?;
                return Ok(true);
            }
            Ok(false)
        })()
        .unwrap_or(false);
        if !valid {
            instance.error = Some("위젯 파일을 확인하지 못했어요. 데이터는 보존했어요.".into());
            put(db, &instance)?;
        } else if super::is_package_error(instance.error.as_deref()) {
            instance.error = None;
            put(db, &instance)?;
        }
        let before = instance.data.clone();
        let migrated = db
            .execute(
                "DELETE FROM widget_preferences WHERE key=?1",
                [format!("widget-migrated:{}", instance.id)],
            )
            .map_err(err)?
            > 0;
        if !migrated {
            suspend(&mut instance, chrono::Utc::now().timestamp_millis(), true)?;
        }
        if instance.data != before {
            instance.revision += 1;
            put(db, &instance)?;
        }
    }
    discard_pending(db)
}

fn active_data(db: &Connection) -> Result<BTreeMap<String, Value>> {
    Ok(instances(db)?
        .into_iter()
        .filter(|entry| !super::is_retired(&entry.kind))
        .map(|entry| (entry.kind, entry.data))
        .collect())
}

// Body and widget gestures own the same inventory and reaction cooldown.
#[cfg(test)]
pub(crate) fn body_interaction(
    db: &Connection,
    character_id: &str,
    action: &str,
    request_id: &str,
    now: i64,
) -> Result<Option<WidgetEvent>> {
    let slot = crate::characters::active_ids(db)?
        .iter()
        .position(|id| id == character_id)
        .ok_or("활성 캐릭터가 아니에요.")?;
    Ok(body_interaction_at(db, character_id, slot, action, request_id, now)?.event)
}

pub(crate) struct BodyInteraction {
    pub accepted: bool,
    pub event: Option<WidgetEvent>,
}

// A runtime actor ticket is validated by the caller under action before this
// transaction. This path preserves the shared receipt/inventory/cooldown engine.
pub(crate) fn body_interaction_with_actor(
    db: &Connection,
    actor: &crate::characters::InstalledCharacter,
    slot: usize,
    action: &str,
    request_id: &str,
    now: i64,
) -> Result<BodyInteraction> {
    if slot >= crate::characters::MAX_ROSTER
        || crate::characters::get(db, &actor.id)?.definition != actor.definition
    {
        return Err("교감 인물이나 정의가 바뀌었어요.".into());
    }
    body_interaction_at(db, &actor.id, slot, action, request_id, now)
}

fn body_interaction_at(
    db: &Connection,
    character_id: &str,
    slot: usize,
    action: &str,
    request_id: &str,
    now: i64,
) -> Result<BodyInteraction> {
    uuid::Uuid::parse_str(request_id)
        .map_err(|_| "교감 요청 식별자가 올바르지 않아요.".to_string())?;
    if !matches!(
        action,
        "poke" | "stroke" | "cheek-grab" | "snack" | "drink" | "gift"
    ) {
        return Err("알 수 없는 교감 동작이에요.".into());
    }
    let tx = db.unchecked_transaction().map_err(err)?;
    let fingerprint = format!("body:{character_id}:{action}");
    let previous: Option<String> = tx
        .query_row(
            "SELECT fingerprint FROM widget_requests WHERE id=?",
            [request_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(previous) = previous {
        if previous != fingerprint {
            return Err("이미 사용한 교감 요청의 내용이 달라졌어요.".into());
        }
        return Ok(BodyInteraction {
            accepted: false,
            event: None,
        });
    }
    let mut instance = instances(&tx)?
        .into_iter()
        .find(|instance| instance.kind == "interaction")
        .unwrap_or(WidgetInstance {
            id: uuid::Uuid::new_v4().to_string(),
            kind: "interaction".into(),
            version: 1,
            revision: 0,
            data: super::toys::initial("interaction"),
            error: None,
        });
    let input = json!({"character":((b'A' + slot as u8) as char).to_string(),"owner":character_id});
    let effect = super::toys::act("interaction", &instance.data, action, &input, now, 0)?;
    let mut draft = effect.events.into_iter().next().map(|mut event| {
        event.payload["source"] = json!("body");
        event
    });
    if matches!(action, "poke" | "stroke" | "cheek-grab" | "snack") {
        let user_id = crate::store::active_user_id(&tx)?;
        tx.execute("INSERT INTO character_touches(character_id,user_id,action,count,last_at) VALUES(?1,?2,?3,1,?4) ON CONFLICT(character_id,user_id,action) DO UPDATE SET count=count+1,last_at=excluded.last_at", params![character_id, user_id, action, now]).map_err(err)?;
        tx.execute("INSERT INTO character_touch_events(character_id,user_id,created_at) VALUES(?1,?2,?3)", params![character_id, user_id, now]).map_err(err)?;
        tx.execute("DELETE FROM character_touch_events WHERE created_at<?1", [now.saturating_sub(172_800_000)]).map_err(err)?;
        let (total, action_count): (i64, i64) = tx.query_row(
            "SELECT SUM(count),SUM(CASE WHEN action=?3 THEN count ELSE 0 END) FROM character_touches WHERE character_id=?1 AND user_id=?2",
            params![character_id, user_id, action],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(err)?;
        const MILESTONES: [i64; 9] = [1, 10, 50, 100, 200, 500, 1000, 2000, 5000];
        let milestone = if MILESTONES.contains(&total) {
            Some((total, "total"))
        } else if MILESTONES.contains(&action_count) {
            Some((action_count, if action == "cheek-grab" { "cheek" } else { action }))
        } else {
            None
        };
        if let Some((number, counter)) = milestone {
            let event = draft.get_or_insert_with(|| EventDraft {
                kind: "interaction.milestone".into(),
                text: String::new(),
                payload: json!({"source":"body","character":((b'A' + slot as u8) as char).to_string(),"owner":character_id,"action":action}),
            });
            event.payload["milestone"] = json!(number);
            event.payload["counter"] = json!(counter);
        }
    }
    instance.data = effect.data;
    instance.revision += 1;
    put(&tx, &instance)?;
    tx.execute(
        "INSERT INTO widget_requests VALUES(?1,?2)",
        params![request_id, fingerprint],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(BodyInteraction {
        accepted: true,
        event: draft.map(|event| WidgetEvent {
            id: request_id.into(),
            instance_id: instance.id,
            widget_kind: "interaction".into(),
            revision: instance.revision,
            created_at: now,
            expires_at: now + 30_000,
            event,
        }),
    })
}

pub fn execute(db: &Connection, request: &WidgetRequest, now: i64, entropy: u64) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    execute_in_transaction(&tx, request, now, entropy)?;
    tx.commit().map_err(err)
}

// The caller owns the transaction, including its durable operation receipt.
pub(crate) fn execute_in_transaction(
    tx: &Connection,
    request: &WidgetRequest,
    now: i64,
    entropy: u64,
) -> Result<()> {
    uuid::Uuid::parse_str(&request.request_id)
        .map_err(|_| "요청 식별자가 올바르지 않아요.".to_string())?;
    let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(request).map_err(err)?));
    let previous: Option<String> = tx
        .query_row(
            "SELECT fingerprint FROM widget_requests WHERE id=?",
            [&request.request_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(previous) = previous {
        return if previous == fingerprint {
            Ok(())
        } else {
            Err("이미 사용한 요청 식별자의 내용이 달라졌어요.".into())
        };
    }
    let instance = get(tx, &request.instance_id)?;
    if instance.revision != request.expected_revision {
        return Err(
            "다른 화면에서 위젯이 변경됐어요. 최신 상태를 확인하고 다시 시도해 주세요.".into(),
        );
    }
    if instance.kind == "clock" && request.action == "update" {
        if let Some(original) = request.input.get("original") {
            let items = instance.data["anniversaries"].as_array();
            let item = items.and_then(|items| {
                items.iter().find(|item| item["id"] == request.input["id"])
            });
            let featured = if instance.data["featuredEnabled"] == false {
                None
            } else {
                items.and_then(|items| {
                    items
                        .iter()
                        .find(|item| item["id"] == instance.data["featuredId"])
                        .or_else(|| items.first())
                })
            };
            let unchanged = item.is_some_and(|item| {
                original["title"].as_str() == item["title"].as_str()
                    && original["date"].as_str() == item["date"].as_str()
                    && original["repeat"].as_str()
                        == Some(item["repeat"].as_str().filter(|value| !value.is_empty()).unwrap_or("none"))
                    && original["countMode"].as_str()
                        == Some(item["countMode"].as_str().filter(|value| !value.is_empty()).unwrap_or("remaining"))
                    && original["celebrate"].as_bool() == Some(item["celebrate"] == true)
                    && original["showOnWidget"].as_bool()
                        == Some(featured.is_some_and(|featured| featured["id"] == item["id"]))
            });
            if !unchanged {
                return Err("다른 화면에서 기념일이 변경됐어요. 입력한 내용은 그대로 두었어요.".into());
            }
        }
    }
    if (instance.kind == "interaction"
        && matches!(request.action.as_str(), "stroke" | "poke" | "snack"))
        || (matches!(instance.kind.as_str(), "small-match" | "fortune")
            && (request.input.get("character").is_some() || request.input.get("owner").is_some()))
    {
        let slot = request.input["character"]
            .as_str()
            .filter(|slot| matches!(*slot, "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H"))
            .ok_or("함께 지내는 친구를 골라 주세요.")?;
        let character = crate::characters::active_character(tx, &slot.to_ascii_lowercase())?;
        if request.input["owner"]
            .as_str()
            .is_some_and(|owner| owner != character.id)
        {
            return Err("함께 지내는 친구가 바뀌었어요. 다시 골라 주세요.".into());
        }
    }
    let mut related = active_data(tx)?;
    if instance.kind == "focus-timer"
        && matches!(request.action.as_str(), "continue" | "pause")
        && !related.contains_key("todo")
    {
        if let Some(todo) = instances(tx)?
            .into_iter()
            .find(|entry| entry.kind == "todo")
        {
            related.insert("todo".into(), todo.data);
        }
    }
    if instance.kind == "preparation"
        && matches!(request.action.as_str(), "create" | "update")
        && request.input["eventId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    {
        let id = request.input["eventId"]
            .as_str()
            .ok_or("일정을 선택해 주세요.")?;
        let known = related.get("calendar").is_some_and(|data| {
            data["events"].as_array().is_some_and(|events| {
                events.iter().any(|event| {
                    event["id"] == id
                        && event["cancelled"] != true
                        && event["connectionId"].as_str().is_some_and(|connection_id| {
                            !connection_id.trim().is_empty()
                                && (connection_id == "local"
                                    || data["connections"].as_array().is_some_and(|connections| {
                                        connections.iter().any(|connection| {
                                            connection["id"].as_str() == Some(connection_id)
                                        })
                                    }))
                        })
                })
            })
        });
        if !known {
            return Err("현재 조회할 수 있는 일정을 선택해 주세요.".into());
        }
    }
    let effect = if instance.kind == "todo" && request.action == "restore-deleted" {
        todo_delete::restore(tx, &instance, &request.input, now)?
    } else if instance.kind == "preparation" && request.action == "check-promote" {
        promote_preparation_check(tx, &instance, request, &mut related, now, entropy)?
    } else if instance.kind == "preparation"
        && request.action == "create"
        && request.input.get("tasks").is_some()
    {
        create_preparation_with_tasks(tx, &instance, request, &mut related, now, entropy)?
    } else {
        super::act(&instance, request, &related, now, entropy)?
    };
    if instance.kind == "todo" && request.action == "delete" && request.input.get("undoKey").is_some() {
        todo_delete::remember(tx, &instance, &request.input, now)?;
    }
    apply_effect(tx, instance, effect, now)?;
    tx.execute(
        "INSERT INTO widget_requests VALUES(?1,?2)",
        params![request.request_id, fingerprint],
    )
    .map_err(err)?;
    Ok(())
}

fn create_preparation_with_tasks(
    db: &Connection,
    preparation: &WidgetInstance,
    request: &WidgetRequest,
    related: &mut BTreeMap<String, Value>,
    now: i64,
    entropy: u64,
) -> Result<WidgetEffect> {
    let tasks = request.input["tasks"]
        .as_array()
        .ok_or("준비할 일 형식이 올바르지 않아요.")?;
    if tasks.is_empty() {
        return super::act(preparation, request, related, now, entropy);
    }
    let todo = instances(db)?
        .into_iter()
        .find(|item| item.kind == "todo")
        .ok_or("할 일 위젯을 찾지 못했어요.")?;
    let todo_effect = super::planning::act(
        "todo",
        &todo.data,
        "batch-add",
        &json!({"items":tasks}),
        related,
        now,
        entropy,
    )?;
    let before_ids: std::collections::BTreeSet<&str> = todo.data["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_str())
        .collect();
    let created_ids: Vec<&str> = todo_effect.data["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_str())
        .filter(|id| !before_ids.contains(id))
        .collect();
    let mut input = request.input.clone();
    input["todoIds"] = json!(created_ids);
    related.insert("todo".into(), todo_effect.data.clone());
    let effect = super::planning::act(
        "preparation",
        &preparation.data,
        "create",
        &input,
        related,
        now,
        entropy,
    )?;
    apply_effect(db, todo, todo_effect, now)?;
    Ok(effect)
}

fn promote_preparation_check(
    db: &Connection,
    preparation: &WidgetInstance,
    request: &WidgetRequest,
    related: &mut BTreeMap<String, Value>,
    now: i64,
    entropy: u64,
) -> Result<WidgetEffect> {
    let check = preparation.data["envelopes"]
        .as_array()
        .and_then(|envelopes| {
            envelopes
                .iter()
                .find(|envelope| envelope["id"] == request.input["id"])
        })
        .and_then(|envelope| envelope["checks"].as_array())
        .and_then(|checks| {
            checks
                .iter()
                .find(|check| check["id"] == request.input["checkId"])
        })
        .ok_or("준비 항목을 찾을 수 없어요.")?;
    if check["done"] == true {
        return Err("완료한 준비 항목은 먼저 완료를 취소해 주세요.".into());
    }
    let selected = request.input["plannedDate"]
        .as_str()
        .ok_or("계획할 날짜를 선택해 주세요.")?;
    let todo = instances(db)?
        .into_iter()
        .find(|item| item.kind == "todo")
        .ok_or("할 일 위젯을 찾지 못했어요.")?;
    let todo_effect = super::planning::act(
        "todo",
        &todo.data,
        "add",
        &json!({"title":check["text"],"plannedDate":selected}),
        related,
        now,
        entropy,
    )?;
    let todo_id = todo_effect.data["items"]
        .as_array()
        .and_then(|items| items.last())
        .and_then(|item| item["id"].as_str())
        .ok_or("할 일을 만들지 못했어요.")?;
    let mut input = request.input.clone();
    input["todoId"] = json!(todo_id);
    related.insert("todo".into(), todo_effect.data.clone());
    let effect = super::planning::act(
        "preparation",
        &preparation.data,
        "check-promote",
        &input,
        related,
        now,
        entropy,
    )?;
    apply_effect(db, todo, todo_effect, now)?;
    Ok(effect)
}

/// The diary transaction owns both the move history and the live planning change.
pub(crate) fn move_diary_todo(
    db: &Connection,
    todo_id: &str,
    from_date: &str,
    to_date: &str,
    title: &str,
) -> Result<()> {
    let todo = instances(db)?
        .into_iter()
        .find(|item| item.kind == "todo")
        .ok_or("할 일 위젯을 찾지 못했어요.")?;
    let item = todo.data["items"]
        .as_array()
        .and_then(|items| items.iter().find(|item| item["id"] == todo_id))
        .ok_or("옮길 할 일을 찾을 수 없어요.")?;
    let planned = if item.get("plannedDate").is_some() {
        item["plannedDate"].as_str().map(str::to_owned)
    } else {
        item["dueDate"].as_str().map(str::to_owned).or_else(|| {
            item["dueAt"]
                .as_i64()
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|at| {
                    at.with_timezone(&chrono::Local)
                        .format("%Y-%m-%d")
                        .to_string()
                })
        })
    };
    if planned.as_deref() != Some(from_date)
        || item["title"] != title
        || item["completedAt"].is_number()
    {
        return Err("할 일이 바뀌었거나 이미 완료됐어요. 최신 내용을 다시 확인해 주세요.".into());
    }
    let now = chrono::Utc::now().timestamp_millis();
    let effect = super::planning::act(
        "todo",
        &todo.data,
        "plan",
        &json!({"ids":[todo_id],"date":to_date}),
        &BTreeMap::new(),
        now,
        0,
    )?;
    apply_effect(db, todo, effect, now)
}

fn apply_effect(
    db: &Connection,
    mut instance: WidgetInstance,
    effect: WidgetEffect,
    now: i64,
) -> Result<()> {
    let changed = instance.data != effect.data;
    if !changed && effect.events.is_empty() {
        return Ok(());
    }
    instance.data = effect.data;
    instance.revision += 1;
    if !super::is_package_error(instance.error.as_deref()) {
        instance.error = None;
    }
    put(db, &instance)?;
    for draft in effect.events {
        if draft.text.chars().count() > 2000 || draft.kind.len() > 80 {
            return Err("위젯 사건의 크기가 제한을 넘었어요.".into());
        }
        let event = WidgetEvent {
            id: uuid::Uuid::new_v4().to_string(),
            instance_id: instance.id.clone(),
            widget_kind: instance.kind.clone(),
            revision: instance.revision,
            created_at: now,
            expires_at: now.saturating_add(30_000),
            event: draft,
        };
        db.execute(
            "INSERT INTO widget_events(id,instance_id,data,pending) VALUES(?1,?2,?3,1)",
            params![
                event.id,
                event.instance_id,
                serde_json::to_string(&event).map_err(err)?
            ],
        )
        .map_err(err)?;
        db.execute(
            "INSERT OR IGNORE INTO widget_journal SELECT ?1 WHERE ?2 != 'planner-anniversary' OR NOT EXISTS (SELECT 1 FROM widget_events e JOIN widget_journal j ON j.event_id=e.id WHERE e.instance_id=?3 AND json_extract(e.data,'$.kind')='planner-anniversary' AND json_extract(e.data,'$.payload.anniversaryId')=?4 AND json_extract(e.data,'$.payload.date')=?5)",
            params![event.id, event.event.kind, event.instance_id, event.event.payload["anniversaryId"].as_str(), event.event.payload["date"].as_str()],
        )
        .map_err(err)?;
        if event.event.kind == "item-acquired" {
            collect_item(db, &event.event)?;
        }
    }
    if instance.kind == "todo" {
        synchronize_jar(db)?;
    }
    prune_pending(db, now)?;
    Ok(())
}

pub(crate) fn record_widget_moments(
    db: &Connection,
    before: &WidgetInstance,
    after: &WidgetInstance,
    present: &[String],
    now: i64,
) -> Result<bool> {
    record_widget_moments_since(db, before, after, present, now, None)
}

fn record_widget_moments_since(
    db: &Connection,
    before: &WidgetInstance,
    after: &WidgetInstance,
    present: &[String],
    now: i64,
    previous: Option<i64>,
) -> Result<bool> {
    use chrono::TimeZone;
    if present.is_empty() {
        return Ok(false);
    }
    let Some(user) = crate::store::current_user(db)? else {
        return Ok(false);
    };
    let moment = match before.kind.as_str() {
        "fishing" => after.data["collected"].as_object().and_then(|collected| {
            collected.iter().find_map(|(id, count)| {
                (count.as_u64() == Some(1) && before.data["collected"][id].as_u64().unwrap_or(0) == 0)
                    .then(|| ("first-catch", format!("처음 잡은 {}", after.data["lastCatch"].as_str().unwrap_or("물고기")), Some(id.clone()), json!({"itemId": id})))
            })
        }),
        "plant" if before.data["stage"].as_u64().unwrap_or(0) < 3 && after.data["stage"].as_u64() == Some(3) => {
            Some(("bloom", "꽃이 핀 날".into(), Some(before.id.clone()), json!({"widgetId":before.id})))
        }
        "focus-timer" => {
            let local = chrono::Local.timestamp_millis_opt(now).single().ok_or("시각이 올바르지 않아요.")?;
            let midnight = local.date_naive().and_hms_opt(0, 0, 0).ok_or("시각이 올바르지 않아요.")?;
            let start = chrono::Local.from_local_datetime(&midnight).earliest().ok_or("시각이 올바르지 않아요.")?.timestamp_millis();
            let total = |data: &Value, at: i64, include_running: bool| -> i64 {
                let closed: i64 = data["sessions"].as_array().into_iter().flatten().chain(data.get("activeSession").filter(|session| session.is_object())).flat_map(|session| session["segments"].as_array().into_iter().flatten()).filter_map(|segment| {
                    let from = segment["startAt"].as_i64()?.max(start);
                    let until = segment["endAt"].as_i64()?.min(at);
                    Some(until.saturating_sub(from).max(0))
                }).sum();
                let active = &data["activeSession"];
                let running = if include_running {
                    active["runningSince"].as_i64().map(|running_since| {
                        let remaining = active["durationMs"].as_i64().unwrap_or(0).saturating_sub(active["elapsedMs"].as_i64().unwrap_or(0)).max(0);
                        let end = at.min(data["deadline"].as_i64().unwrap_or(at)).min(running_since.saturating_add(remaining));
                        end.saturating_sub(running_since.max(start)).max(0)
                    }).unwrap_or(0)
                } else { 0 };
                closed.saturating_add(running)
            };
            let before_ms = total(&before.data, previous.unwrap_or(now), previous.is_some());
            let after_ms = total(&after.data, now, true);
            (before_ms < 3_600_000 && after_ms >= 3_600_000).then(|| ("focus-day", format!("오늘 {}분 집중한 날", after_ms / 60_000), None, json!({"minutes":after_ms / 60_000})))
        }
        _ => None,
    };
    let mut changed = false;
    if let Some((event, summary, reference, refs)) = moment {
        if event == "focus-day" {
            let day = chrono::Local.timestamp_millis_opt(now).single().ok_or("시각이 올바르지 않아요.")?.format("%Y-%m-%d").to_string();
            let key = format!("moment:focus-day:{}:{day}", user.id);
            if db.execute("INSERT OR IGNORE INTO widget_preferences(key,value) VALUES(?1,'recorded')", [&key]).map_err(err)? == 0 {
                return Ok(false);
            }
        }
        for character_id in present {
            changed |= crate::store::insert_moment(db, character_id, &user.id, event, &summary, now, reference.as_deref(), refs.clone(), Some(&before.kind), Some(&before.id))?;
        }
    }
    Ok(changed)
}

pub fn commit_data(
    db: &Connection,
    id: &str,
    expected_revision: i64,
    data: Value,
    events: Vec<EventDraft>,
    now: i64,
) -> Result<()> {
    commit_data_with_presence(db, id, expected_revision, data, events, now, &[])
}

pub(crate) fn commit_data_with_presence(
    db: &Connection,
    id: &str,
    expected_revision: i64,
    data: Value,
    events: Vec<EventDraft>,
    now: i64,
    present: &[String],
) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let instance = get(&tx, id)?;
    if super::is_retired(&instance.kind) || instance.revision != expected_revision {
        return Err("이미 변경되거나 중지된 위젯의 결과는 적용하지 않았어요.".into());
    }
    if !present.is_empty() {
        if let Some(user) = crate::store::current_user(&tx)? {
            for event in events.iter().filter(|event| event.kind == "planner-anniversary") {
                if let (Some(id), Some(title)) = (event.payload["anniversaryId"].as_str(), event.payload["title"].as_str()) {
                    for character_id in present {
                        crate::store::insert_moment(&tx, character_id, &user.id, "anniversary", &format!("‘{title}’ 기념일을 함께"), now, Some(id), json!({"anniversaryId":id}), Some(&instance.kind), Some(&instance.id))?;
                    }
                }
            }
        }
    }
    apply_effect(&tx, instance, WidgetEffect { data, events }, now)?;
    tx.commit().map_err(err)
}

pub(crate) fn record_external_notice(
    db: &Connection,
    instance: &WidgetInstance,
    draft: EventDraft,
    now: i64,
) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let current = get(&tx, &instance.id)?;
    if current.kind != "external-notice"
        || current.revision != instance.revision || current.data["enabled"] == false
    {
        return Err("바깥 알림 설정이 바뀌었어요.".into());
    }
    tx.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.kind')='external-notice' AND json_extract(data,'$.expiresAt')<=?1", [now]).map_err(err)?;
    let event = WidgetEvent {
        id: uuid::Uuid::new_v4().to_string(),
        instance_id: current.id,
        widget_kind: current.kind,
        revision: current.revision,
        created_at: now,
        expires_at: now.saturating_add(3_600_000),
        event: draft,
    };
    tx.execute(
        "INSERT INTO widget_events(id,instance_id,data,pending) VALUES(?1,?2,?3,1)",
        params![event.id, event.instance_id, serde_json::to_string(&event).map_err(err)?],
    ).map_err(err)?;
    tx.execute("INSERT INTO widget_journal VALUES(?1)", [&event.id]).map_err(err)?;
    tx.commit().map_err(err)
}

pub(crate) fn record_daily_weather_event(
    db: &Connection,
    instance: &WidgetInstance,
    draft: EventDraft,
    day: &str,
    now: i64,
) -> Result<bool> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let key = format!("weather-talk:{}", draft.kind);
    let previous: Option<String> = tx
        .query_row(
            "SELECT value FROM widget_preferences WHERE key=?1",
            [&key],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    if previous.as_deref() == Some(day) {
        return Ok(false);
    }
    let pending: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM widget_events WHERE pending=1 AND json_extract(data,'$.kind')=?1 AND json_extract(data,'$.payload.day')=?2 AND json_extract(data,'$.expiresAt')>?3)",
        params![draft.kind, day, now],
        |row| row.get(0),
    ).map_err(err)?;
    if pending {
        return Ok(false);
    }
    let current = get(&tx, &instance.id)?;
    if super::is_retired(&current.kind)
        || current.revision != instance.revision
        || !reaction_enabled(&tx, &current.id)?
    {
        return Ok(false);
    }
    let event = WidgetEvent {
        id: uuid::Uuid::new_v4().to_string(),
        instance_id: instance.id.clone(),
        widget_kind: instance.kind.clone(),
        revision: instance.revision,
        created_at: now,
        expires_at: now.saturating_add(30_000),
        event: draft,
    };
    tx.execute(
        "INSERT INTO widget_events(id,instance_id,data,pending) VALUES(?1,?2,?3,1)",
        params![
            event.id,
            event.instance_id,
            serde_json::to_string(&event).map_err(err)?
        ],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT OR IGNORE INTO widget_journal VALUES(?1)",
        [&event.id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(true)
}

pub(crate) fn weather_reaction_started(db: &Connection, kind: &str, day: &str) -> Result<bool> {
    let previous: Option<String> = db.query_row(
        "SELECT value FROM widget_preferences WHERE key=?1",
        [format!("weather-talk:{kind}")],
        |row| row.get(0),
    ).optional().map_err(err)?;
    Ok(previous.as_deref() == Some(day))
}

pub(crate) fn mark_weather_reaction_day(db: &Connection, kind: &str, day: &str) -> Result<()> {
    db.execute(
        "INSERT INTO widget_preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![format!("weather-talk:{kind}"), day],
    ).map_err(err)?;
    Ok(())
}

pub(crate) fn mark_weather_reaction_started(db: &Connection, event: &WidgetEvent) -> Result<()> {
    if !matches!(event.event.kind.as_str(), "weather.last-year" | "weather.rain-tomorrow") {
        return Ok(());
    }
    let Some(day) = event.event.payload["day"].as_str() else {
        return Ok(());
    };
    mark_weather_reaction_day(db, &event.event.kind, day)
}

pub(crate) fn record_desktop_result(
    db: &Connection,
    id: &str,
    revision: i64,
    draft: EventDraft,
    now: i64,
    pending: bool,
) -> Result<bool> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let instance = get(&tx, id)?;
    if super::is_retired(&instance.kind) || instance.revision != revision {
        return Ok(false);
    }
    let event = WidgetEvent {
        id: uuid::Uuid::new_v4().to_string(),
        instance_id: id.into(),
        widget_kind: instance.kind.clone(),
        revision,
        created_at: now,
        expires_at: now + 30_000,
        event: draft,
    };
    let data = serde_json::to_string(&event).map_err(err)?;
    tx.execute(
        "INSERT INTO desktop_toy_results VALUES(?1,?2,?3,?4,?5)",
        params![event.id, id, instance.kind, now, data],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT INTO widget_events(id,instance_id,data,pending) VALUES(?1,?2,?3,?4)",
        params![event.id, id, data, pending],
    )
    .map_err(err)?;
    tx.execute("INSERT INTO widget_journal VALUES(?1)", [&event.id])
        .map_err(err)?;
    prune_pending(&tx, now)?;
    tx.commit().map_err(err)?;
    Ok(true)
}

fn collect_item(db: &Connection, event: &EventDraft) -> Result<()> {
    let Some(mut collection) = instances(db)?
        .into_iter()
        .find(|entry| entry.kind == "collection")
    else {
        return Ok(());
    };
    let item_id = event.payload["itemId"]
        .as_str()
        .ok_or("획득품 식별자를 찾지 못했어요.")?;
    let name = event.payload["name"]
        .as_str()
        .ok_or("획득품 이름을 찾지 못했어요.")?;
    let quantity = event.payload["quantity"]
        .as_u64()
        .filter(|value| *value == 1)
        .ok_or("획득 수량이 올바르지 않아요.")?;
    let items = collection.data["items"]
        .as_array_mut()
        .ok_or("수집함 데이터를 읽지 못했어요.")?;
    if let Some(item) = items.iter_mut().find(|item| item["itemId"] == item_id) {
        item["quantity"] = json!(item["quantity"]
            .as_u64()
            .unwrap_or(0)
            .saturating_add(quantity));
    } else {
        items.push(json!({"itemId":item_id,"name":name,"quantity":quantity}));
    }
    collection.revision += 1;
    put(db, &collection)
}

/// The jar mirrors the todo owner: every direct completion, including each
/// frequency record, is one marble.
fn synchronize_jar(db: &Connection) -> Result<()> {
    let all = instances(db)?;
    let Some(mut jar) = all
        .iter()
        .find(|entry| entry.kind == "completion-jar")
        .cloned()
    else {
        return Ok(());
    };
    let mut completed = all
        .iter()
        .find(|entry| entry.kind == "todo")
        .and_then(|entry| entry.data["items"].as_array())
        .into_iter()
        .flatten()
        .flat_map(|item| {
            let mut marbles = vec![];
            if item["completedAt"].is_number() {
                marbles.push(json!({"id":item["id"],"title":item["title"],"completedAt":item["completedAt"]}));
            }
            for record in item["frequencyRecords"].as_array().into_iter().flatten() {
                marbles.push(json!({"id":record["id"],"title":item["title"],"completedAt":record["createdAt"]}));
            }
            marbles
        })
        .collect::<Vec<_>>();
    completed.sort_by_key(|marble| std::cmp::Reverse(marble["completedAt"].as_i64().unwrap_or(0)));
    let data = json!({"completed":completed});
    if jar.data != data {
        jar.data = data;
        jar.revision += 1;
        put(db, &jar)?;
    }
    Ok(())
}

#[cfg(test)]
pub fn advance(db: &Connection, now: i64) -> Result<bool> {
    advance_with_continuity(db, now, true)
}

#[cfg(test)]
pub fn advance_with_continuity(db: &Connection, now: i64, continuous: bool) -> Result<bool> {
    advance_with_presence(db, now, continuous, &[], None, true)
}

pub fn advance_with_presence(db: &Connection, now: i64, continuous: bool, present: &[String], previous: Option<i64>, allow_auto_focus: bool) -> Result<bool> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let mut changed = false;
    let all = instances(&tx)?;
    let related = all
        .iter()
        .filter(|entry| entry.kind == "todo")
        .map(|entry| (entry.kind.clone(), entry.data.clone()))
        .collect();
    for instance in all
        .into_iter()
        .filter(|entry| !super::is_retired(&entry.kind))
    {
        let effect = if instance.kind == "focus-timer" && !continuous {
            super::planning::suspend_timer(&instance.data, now, true).map(|data| {
                (data != instance.data).then_some(WidgetEffect {
                    data,
                    events: vec![],
                })
            })
        } else if instance.kind == "focus-timer" {
            super::planning::tick_timer(&instance.data, now, &related, allow_auto_focus)
        } else {
            super::tick(&instance, now)
        };
        match effect {
            Ok(Some(effect)) => {
                let before = instance.clone();
                apply_effect(&tx, instance, effect, now)?;
                let after = get(&tx, &before.id)?;
                if continuous || before.kind != "focus-timer" {
                    record_widget_moments_since(&tx, &before, &after, present, now, previous)?;
                }
                changed = true;
            }
            Ok(None) => {
                if continuous && instance.kind == "focus-timer" {
                    changed |= record_widget_moments_since(&tx, &instance, &instance, present, now, previous)?;
                }
            }
            Err(error) => {
                let mut failed = instance;
                if !super::is_package_error(failed.error.as_deref())
                    && failed.error.as_deref() != Some(&error)
                {
                    failed.error = Some(error);
                    put(&tx, &failed)?;
                    changed = true;
                }
            }
        }
    }
    tx.execute("DELETE FROM widget_events WHERE json_extract(data,'$.createdAt')<? AND NOT (pending=1 AND json_extract(data,'$.kind') IN ('timer-finished','planner-reminder')) AND NOT EXISTS(SELECT 1 FROM widget_journal WHERE event_id=widget_events.id)",[now.saturating_sub(300_000)]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(changed)
}

pub(crate) fn discard_automatic_desktop_pending(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND id IN (SELECT id FROM desktop_toy_results) AND json_extract(data,'$.payload.automatic')=1", [])
        .map_err(err)?;
    Ok(())
}

pub(crate) fn music_launch_enabled(db: &Connection, id: &str) -> Result<bool> {
    let value: Option<String> = db.query_row(
        "SELECT value FROM widget_preferences WHERE key=?1",
        [format!("music-launch:{id}")],
        |row| row.get(0),
    ).optional().map_err(err)?;
    Ok(value.as_deref() != Some("0"))
}

pub(crate) fn set_music_launch(db: &Connection, id: &str, enabled: bool) -> Result<()> {
    db.execute(
        "INSERT INTO widget_preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![format!("music-launch:{id}"), if enabled { "1" } else { "0" }],
    ).map_err(err)?;
    Ok(())
}

pub(crate) fn reaction_enabled(db: &Connection, id: &str) -> Result<bool> {
    let value: Option<String> = db
        .query_row(
            "SELECT value FROM widget_preferences WHERE key=?1",
            [format!("reaction:{id}")],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    Ok(value.as_deref() != Some("0"))
}

pub(crate) fn set_reaction(db: &Connection, id: &str, enabled: bool) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    if reaction_enabled(&tx, id)? == enabled {
        return tx.commit().map_err(err);
    }
    tx.execute(
        "UPDATE widget_events SET pending=0 WHERE pending=1 AND instance_id=?1",
        [id],
    )
    .map_err(err)?;
    tx.execute("DELETE FROM widget_state_pending WHERE widget_id=?1", [id])
        .map_err(err)?;
    if !enabled {
        let has_moment_events: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='moment_events')",
            [], |row| row.get(0),
        ).map_err(err)?;
        if has_moment_events {
            tx.execute("DELETE FROM moment_events WHERE widget_id=?1", [id]).map_err(err)?;
        }
    }
    if enabled {
        // Changes made while reactions were off become the next observation baseline.
        super::generated::invalidate_rule_source(&tx, id)?;
        tx.execute(
            "DELETE FROM widget_preferences WHERE key=?1",
            [format!("reaction:{id}")],
        )
        .map_err(err)?;
    } else {
        tx.execute("INSERT INTO widget_preferences(key,value) VALUES(?1,'0') ON CONFLICT(key) DO UPDATE SET value='0'", [format!("reaction:{id}")]).map_err(err)?;
    }
    tx.commit().map_err(err)
}

pub fn discard_pending(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1", [])
        .map_err(err)?;
    Ok(())
}

pub(crate) fn discard_pending_except_temporal(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.kind') NOT IN ('timer-finished','planner-reminder')", []).map_err(err)?;
    Ok(())
}

pub(crate) fn temporal_reaction(event: &WidgetEvent) -> bool {
    matches!(event.event.kind.as_str(), "timer-finished" | "planner-reminder")
}

pub(crate) fn mark_temporal_reaction_displayed(db: &Connection, event: &WidgetEvent) -> Result<()> {
    if temporal_reaction(event) {
        db.execute("UPDATE widget_events SET data=json_set(data,'$.payload.temporalDisplayed',json('true')) WHERE id=?1", [&event.id]).map_err(err)?;
    }
    Ok(())
}

fn prune_pending(db: &Connection, now: i64) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND ((json_extract(data,'$.kind') NOT IN ('timer-finished','planner-reminder') AND json_extract(data,'$.expiresAt')<=?1) OR NOT EXISTS(SELECT 1 FROM widget_instances i WHERE i.id=widget_events.instance_id AND (json_extract(widget_events.data,'$.kind')='planner-reminder' OR i.revision=json_extract(widget_events.data,'$.revision'))))", [now]).map_err(err)?;
    let mut statement = db.prepare("SELECT data FROM widget_events WHERE pending=1 AND json_extract(data,'$.kind') IN ('timer-finished','planner-reminder') AND seq NOT IN (SELECT seq FROM widget_events WHERE pending=1 AND json_extract(data,'$.kind')!='external-notice' ORDER BY CASE WHEN json_extract(data,'$.kind') IN ('timer-finished','calendar-reminder','planner-reminder') THEN 0 ELSE 1 END, CASE WHEN json_extract(data,'$.kind') IN ('timer-finished','planner-reminder') THEN seq ELSE -seq END LIMIT 8)").map_err(err)?;
    let overflow = statement.query_map([], |row| row.get::<_, String>(0)).map_err(err)?
        .map(|row| serde_json::from_str::<WidgetEvent>(&row.map_err(err)?).map_err(err))
        .collect::<Result<Vec<_>>>()?;
    drop(statement);
    super::reminders::record_overflow(db, &overflow, now)?;
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.kind')!='external-notice' AND seq NOT IN (SELECT seq FROM widget_events WHERE pending=1 AND json_extract(data,'$.kind')!='external-notice' ORDER BY CASE WHEN json_extract(data,'$.kind') IN ('timer-finished','calendar-reminder','planner-reminder') THEN 0 ELSE 1 END, CASE WHEN json_extract(data,'$.kind') IN ('timer-finished','planner-reminder') THEN seq ELSE -seq END LIMIT 8)", []).map_err(err)?;
    Ok(())
}

/// A paused or finished timer is not focus; `now` is in milliseconds like the timer deadline.
pub fn focus_active(db: &Connection, now: i64) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM widget_instances WHERE kind='focus-timer' AND json_extract(data,'$.status')='running' AND json_extract(data,'$.mode')='focus' AND json_extract(data,'$.deadline')>?1)",
        [now],
        |row| row.get(0),
    )
    .map_err(err)
}

/// Focus drops balloon reactions; OS notifications are delivered independently.
pub(crate) fn discard_pending_during_focus(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND NOT COALESCE(json_extract(data,'$.widgetKind')='focus-timer' AND json_extract(data,'$.kind')='timer-finished' AND json_extract(data,'$.payload.mode')='rest' AND json_type(data,'$.payload.nextTitle')='text', 0)", []).map_err(err)?;
    Ok(())
}

/// Silence preserves important reminders and an explicitly requested greeting preview.
pub(crate) fn discard_pending_during_quiet(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.kind') NOT IN ('timer-finished','focus-long-rest-started','calendar-reminder','planner-reminder') AND NOT (json_extract(data,'$.kind')='planner-mood' AND COALESCE(json_extract(data,'$.payload.preview'),0)=1) AND NOT (json_extract(data,'$.kind')='external-notice' AND COALESCE(json_extract(data,'$.payload.urgent'),0)=1)", [])
        .map_err(err)?;
    Ok(())
}

pub(crate) fn discard_pending_external_notice(db: &Connection) -> Result<()> {
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.kind')='external-notice'", [])
        .map_err(err)?;
    Ok(())
}

fn without_toy_statistics(mut event: WidgetEvent) -> WidgetEvent {
    let text = match event.event.kind.as_str() {
        "ball.stopped" | "desktop.ball.stopped" => Some("공이 멈췄어요."),
        "paper-plane.landed" | "desktop.paper-plane.landed" => Some("종이비행기가 착지했어요."),
        "bubbles.streak" => Some("비눗방울을 터뜨렸어요."),
        "desktop.bubbles.popped" | "pet.arrived" | "desktop.pet.rested" => None,
        _ => return event,
    };
    if let Some(text) = text {
        event.event.text = text.into();
    }
    if let Some(payload) = event.event.payload.as_object_mut() {
        for field in [
            "bounces",
            "distance",
            "distanceUnit",
            "best",
            "streak",
            "arrivals",
        ] {
            payload.remove(field);
        }
    }
    event
}

pub fn take_reaction(db: &Connection, now: i64) -> Result<Option<WidgetEvent>> {
    db.execute(
        "UPDATE widget_events SET pending=0 WHERE pending=1 AND json_extract(data,'$.payload.bubbleEnabled')=0",
        [],
    ).map_err(err)?;
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND EXISTS(SELECT 1 FROM widget_preferences WHERE key='reaction:' || widget_events.instance_id AND value='0')", []).map_err(err)?;
    let mut statement = db.prepare("SELECT data FROM widget_events WHERE pending=1 ORDER BY CASE WHEN json_extract(data,'$.kind') IN ('timer-finished','calendar-reminder','planner-reminder') THEN 0 ELSE 1 END, CASE WHEN json_extract(data,'$.kind') IN ('external-notice','timer-finished','planner-reminder') THEN seq ELSE -seq END LIMIT 8").map_err(err)?;
    let events = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(err)?
        .map(|row| serde_json::from_str::<WidgetEvent>(&row.map_err(err)?).map_err(err))
        .collect::<Result<Vec<_>>>()?;
    drop(statement);
    let all = instances(db)?;
    let result = events.into_iter().find(|event| {
        (temporal_reaction(event) || event.expires_at > now)
            && all.iter().any(|instance| {
                instance.id == event.instance_id && (event.event.kind == "planner-reminder" || instance.revision == event.revision)
            })
            && super::manifest(&event.widget_kind).is_ok()
    });
    db.execute("UPDATE widget_events SET pending=0 WHERE pending=1 AND ((json_extract(data,'$.kind') NOT IN ('external-notice','timer-finished','planner-reminder')) OR id=?1 OR (json_extract(data,'$.kind') NOT IN ('timer-finished','planner-reminder') AND json_extract(data,'$.expiresAt')<=?2) OR NOT EXISTS(SELECT 1 FROM widget_instances i WHERE i.id=widget_events.instance_id AND (json_extract(widget_events.data,'$.kind')='planner-reminder' OR i.revision=json_extract(widget_events.data,'$.revision'))))", params![result.as_ref().map(|event| event.id.as_str()), now]).map_err(err)?;
    Ok(result.map(without_toy_statistics))
}

pub fn journal(
    db: &Connection,
    before: Option<i64>,
    start_at: i64,
    end_at: i64,
) -> Result<Vec<(i64, WidgetEvent)>> {
    if start_at >= end_at {
        return Err("기록을 조회할 날짜 범위가 올바르지 않아요.".into());
    }
    let mut statement = db.prepare("SELECT e.seq,e.data FROM widget_events e JOIN widget_journal j ON j.event_id=e.id WHERE e.seq<?1 AND json_extract(e.data,'$.createdAt')>=?2 AND json_extract(e.data,'$.createdAt')<?3 ORDER BY e.seq DESC LIMIT 100").map_err(err)?;
    let rows = statement
        .query_map([before.unwrap_or(i64::MAX), start_at, end_at], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(err)?;
    rows.map(|row| {
        let (sequence, data) = row.map_err(err)?;
        Ok((
            sequence,
            without_toy_statistics(serde_json::from_str(&data).map_err(err)?),
        ))
    })
    .collect()
}

/// Internal telemetry only; caller holds the app action lock and has read the latest row.
/// Do not invalidate in-flight user commands or event revisions for every sample.
pub(crate) fn save_usage_observation(
    db: &Connection,
    id: &str,
    revision: i64,
    data: &Value,
) -> Result<()> {
    let changed = db.execute(
        "UPDATE widget_instances SET data=?1 WHERE id=?2 AND revision=?3 AND kind='focus-timer' AND installed=1 AND enabled=1",
        params![serde_json::to_string(data).map_err(err)?, id, revision],
    ).map_err(err)?;
    if changed != 1 {
        return Err("사용 시간 관측 대상이 변경됐어요.".into());
    }
    Ok(())
}
