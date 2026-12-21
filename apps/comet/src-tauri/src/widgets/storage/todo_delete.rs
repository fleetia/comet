//! The regular delete still commits immediately. One short-lived, connection-scoped receipt
//! keeps the original row out of persistent widget data and out of UI-supplied restore input.
use super::{err, Result, WidgetEffect, WidgetInstance};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
struct Receipt {
    item: Value,
    index: usize,
    previous: Option<String>,
    next: Option<String>,
}

fn key(input: &Value) -> Result<&str> {
    let value = input["undoKey"].as_str().ok_or("삭제 기록이 없어요.")?;
    uuid::Uuid::parse_str(value).map_err(|_| "삭제 기록이 올바르지 않아요.")?;
    Ok(value)
}

pub(super) fn remember(db: &Connection, instance: &WidgetInstance, input: &Value, now: i64) -> Result<()> {
    let key = key(input)?;
    let items = instance.data["items"].as_array().ok_or("할 일 목록을 읽을 수 없어요.")?;
    let index = items.iter().position(|item| item["id"] == input["id"]).ok_or("삭제할 할 일이 없어요.")?;
    let id = |i: usize| items.get(i)?.get("id")?.as_str().map(str::to_owned);
    let receipt = Receipt {
        item: items[index].clone(),
        index,
        previous: index.checked_sub(1).and_then(id),
        next: id(index + 1),
    };
    db.execute(
        "INSERT OR REPLACE INTO temp.todo_delete_undo VALUES(?1,?2,?3,?4)",
        params![instance.id, key, now.saturating_add(30_000), serde_json::to_string(&receipt).map_err(err)?],
    ).map_err(err)?;
    Ok(())
}

pub(super) fn restore(db: &Connection, instance: &WidgetInstance, input: &Value, now: i64) -> Result<WidgetEffect> {
    let key = key(input)?;
    let saved: String = db.query_row(
        "SELECT receipt FROM temp.todo_delete_undo WHERE instance_id=?1 AND undo_key=?2 AND expires>?3",
        params![instance.id, key, now], |row| row.get(0),
    ).optional().map_err(err)?.ok_or("되돌릴 수 있는 삭제 기록이 없어요.")?;
    let receipt: Receipt = serde_json::from_str(&saved).map_err(err)?;
    let mut data = instance.data.clone();
    if !data["lists"].as_array().is_some_and(|lists| lists.iter().any(|list| list["id"] == receipt.item["listId"])) {
        return Err("원래 목록이 삭제되어 복원할 수 없어요.".into());
    }
    let items = data["items"].as_array_mut().ok_or("할 일 목록을 읽을 수 없어요.")?;
    super::super::planning::capacity(items.len())?;
    if items.iter().any(|item| item["id"] == receipt.item["id"]) {
        return Err("같은 할 일이 이미 있어요.".into());
    }
    let locate = |id: &String| items.iter().position(|item| item["id"].as_str() == Some(id.as_str()));
    let at = receipt.next.as_ref().and_then(locate)
        .or_else(|| receipt.previous.as_ref().and_then(locate).map(|i| i+1))
        .unwrap_or(receipt.index.min(items.len()));
    items.insert(at, receipt.item);
    db.execute("DELETE FROM temp.todo_delete_undo WHERE instance_id=?1", [&instance.id]).map_err(err)?;
    Ok(WidgetEffect { data, events: vec![] })
}
