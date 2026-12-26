// 1분마다 도는 일: 단축어가 적은 지출의 분류를 45초 넘게 안 골랐으면 그 사람 폰으로 알림을 보낸다.
import { makePush } from "./push-core.mjs";

const WAIT_MS = 45 * 1000;
const GIVE_UP_MS = 30 * 60 * 1000; // 이보다 오래된 것은 새삼 알리지 않는다

export async function notifyDue(db, { fetchImpl, now = Date.now() } = {}) {
  const { data: rows } = await db.from("push_asks").select("*").is("answered_at", null).is("notified_at", null)
    .gte("asked_at", new Date(now - GIVE_UP_MS).toISOString()).lte("asked_at", new Date(now - WAIT_MS).toISOString()).limit(20);
  if (!rows?.length) return 0;
  const { data: meta } = await db.from("app_meta").select("value").eq("key", "origin").maybeSingle();
  const push = makePush({ admin: db, fetchImpl, subject: meta?.value });
  for (const member of new Set(rows.map((r) => r.member_id))) {
    const out = await push.sendTo(member);
    const ids = rows.filter((r) => r.member_id === member).map((r) => r.id);
    await db.from("push_asks").update({ notified_at: new Date(now).toISOString(), result: `${out.sent}/${out.devices}` }).in("id", ids);
  }
  return rows.length;
}
