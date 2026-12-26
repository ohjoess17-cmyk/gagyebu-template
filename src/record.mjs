// 아이폰 단축어용 입구.
// 카드 앱이든 은행 앱이든 알림 글만 보내면 된다. 어느 앱인지는 단축어에서 고른다.
// 열쇠(토큰)는 앱 설정에서 만들고, 서버에는 해시만 저장돼 있다. 넣기만 된다.
// 단축어는 두 번 부른다 (먼저 적고 나서 묻기):
//   1) ask와 함께 보내면 분류 없이 바로 적고, 물을 글(question)과 고를 것(choices)을 돌려준다.
//   2) 사람이 고른 것을 category로 다시 보내면 방금 적은 줄에 분류를 붙인다. '무시'가 오면 그 줄을 지운다.
// 창이 뜨지 않거나 답하지 않아도 기록은 분류 없이 남는다.
// 예전 방식(먼저 묻기)도 그대로 된다: preview로 물을 것만 받고(아무것도 적지 않는다), 고르면 category와 함께 보내 적는다.
import {
  alertShape,
  parseAmount,
  parseCardAlert,
  scrubAlert,
  todayKST,
  validDate,
} from "./parse.mjs";
// 노션이 연결돼 있으면 기록을 노션에 적는다
import { loadSettings, makeNotion, makeStore } from "./notion-core.mjs";

export const build = (admin, deps = {}) => {
  const THROTTLE_WINDOW_MS = 60 * 60 * 1000;
  const THROTTLE_MAX = 30;
  const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
  // 먼저 적어 둔 줄에 나중에 온 답(분류·무시)을 붙여 줄 수 있는 시간
  const ATTACH_WINDOW_MS = 48 * 60 * 60 * 1000;
  const LOG_KEEP = 20;
  const ASK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
  // 분류 목록 끝에 붙는 두 가지 선택
  const NO_CATEGORY = "분류 없이 기록";
  const IGNORE = "무시";
  // 들어온 돈인지 나간 돈인지 알 수 없는 알림을 물을 때만 붙는 선택
  const INCOME = "수입으로 기록";

  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });

  const sha256Hex = async (text) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  };

  const askKey = (member, title, amount) => sha256Hex(`${member.id}|${title}|${amount}`);
  /** 분류를 물어봤다고 적어 둔다. 45초 넘게 답이 없으면 push-due.mjs가 그 사람 폰으로 알림을 보낸다. 실패해도 기록에는 영향이 없다. */
  const notifyLater = async (member, title, amount) => {
    try {
      const { data: phones } = await admin.from("push_subscriptions").select("id").eq("member_id", member.id).limit(1);
      if (!phones?.length) return; // 알림을 켠 폰이 없으면 적어 둘 것도 없다
      const id = crypto.randomUUID();
      const now = Date.now();
      await admin.from("push_asks").delete().lt("asked_at", new Date(now - ASK_KEEP_MS).toISOString());
      const { error } = await admin.from("push_asks")
        .insert({ id, member_id: member.id, row_key: await askKey(member, title, amount), asked_at: new Date(now).toISOString() });
      if (error) throw new Error(error.message);
    } catch (e) {
      console.error("notify setup failed:", e?.message);
    }
  };
  /** 답(분류·분류 없이·무시)이 왔으니 알림을 보내지 않는다 */
  const answered = async (member, title, amount) => {
    try {
      await admin.from("push_asks").update({ answered_at: new Date().toISOString() })
        .eq("member_id", member.id).eq("row_key", await askKey(member, title, amount)).is("answered_at", null);
    } catch (e) {
      console.error("answered failed:", e?.message);
    }
  };

  const throttled = async (hit) => {
    const { data: row } = await admin.from("auth_throttle").select("*")
      .eq("key", "shortcut").maybeSingle();
    const fresh = !!row &&
      Date.now() - new Date(row.window_start).getTime() < THROTTLE_WINDOW_MS;
    if (hit) {
      await admin.from("auth_throttle").upsert({
        key: "shortcut",
        count: fresh ? row.count + 1 : 1,
        window_start: fresh ? row.window_start : new Date().toISOString(),
      });
      return false;
    }
    return fresh && row.count >= THROTTLE_MAX;
  };

  const won = (n) => n.toLocaleString("ko-KR") + "원";
  const bothQuestion = (title, amount) =>
    `${title} ${won(amount)} · 나간 돈이면 분류를, 들어온 돈이면 '${INCOME}'을 골라 주세요`;
  const ignored = (removed) =>
    json(200, {
      recorded: false,
      reason: "ignored",
      removed: !!removed,
      message: removed ? "적어 둔 기록을 지웠어요." : "기록하지 않았어요.",
    });
  const kept = (title, amount, note) =>
    json(200, { recorded: true, kept: true, title, amount, message: `${title} ${won(amount)}은 분류 없이 두었어요.` + (note ?? "") });

  // 못 읽은 알림은 숫자를 가린 '모양'만 조금 남긴다. 나중에 읽는 규칙을 고칠 때 쓴다.
  const remember = async (memberId, reason, text) => {
    try {
      const shape = alertShape(text);
      if (!shape) return;
      await admin.from("shortcut_log").insert({ member_id: memberId, reason, shape });
      const { data: old } = await admin.from("shortcut_log").select("id")
        .eq("member_id", memberId).order("created_at", { ascending: false })
        .range(LOG_KEEP, LOG_KEEP + 50);
      if (old?.length) {
        await admin.from("shortcut_log").delete().in("id", old.map((r) => r.id));
      }
    } catch (e) {
      console.error("log failed:", e.message);
    }
  };

  const truthy = (v) => v === true || v === 1 ||
    ["true", "1", "yes", "참", "예"].includes(String(v ?? "").trim().toLowerCase());

  // 단축어가 '목록에서 선택'에 그대로 넣을 분류 이름들
  const categoryNames = async (kind) => {
    const { data } = await admin.from("categories").select("name")
      .eq("kind", kind).eq("archived", false).order("sort", { ascending: true });
    return (data ?? []).map((c) => c.name);
  };

  const serverError = () =>
    json(500, { recorded: false, reason: "server_error", message: "서버에서 문제가 생겼어요." });

  // ── 노션에 적는 길 ──
  // 노션에는 메모·분류(수입)·자동 기록 표시 칸이 없어서 그 값들은 적지 않는다.
  const viaNotion = async (settings, x) => {
    const { member, preview, picked, amount, title, spentOn, isDeposit, isWithdraw, methodOverride, used, askBoth, ask, ignoring } = x;
    const notion = makeNotion({ token: settings.token, ds: settings.ds, api: deps.api, props: settings.props, fetchImpl: deps.fetch, sleep: deps.sleep });
    const store = makeStore(notion);
    const table = isDeposit ? "incomes" : "expenses";
    const dateColumn = isDeposit ? "received_on" : "spent_on";
    const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
    const attachSince = new Date(Date.now() - ATTACH_WINDOW_MS).toISOString();
    const fromDay = new Date(Date.parse(spentOn + "T00:00:00Z") - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const categoryName = picked === NO_CATEGORY ? "" : picked;
    if ((ignoring || picked) && !isDeposit) await answered(member, title, amount);
    const [categories, methods, recent] = await Promise.all([
      isDeposit ? [] : store.run({ table: "categories", op: "select" }),
      isDeposit || preview || ignoring ? [] : store.run({ table: "payment_methods", op: "select" }),
      store.run({ table, op: "select", filters: [["gte", dateColumn, fromDay], ["lte", dateColumn, spentOn]] }),
    ]);
    const category = categoryName ? categories.find((c) => c.name === categoryName) ?? null : null;
    const mine = (r) => r.title === title && Number(r.amount) === amount &&
      (isDeposit || (r.kind === "변동" && r.author === member.name));
    const newestFirst = (a, b) => (a.created_at < b.created_at ? 1 : -1);

    // 이 알림으로 먼저 적어 둔 줄 (이틀 안, 지출이면 아직 분류 없는 줄): 뒤따라온 답을 여기에 붙인다
    const pending = recent
      .filter((r) => mine(r) && (r.created_at ?? "") >= attachSince && (isDeposit || r.category_id == null))
      .sort(newestFirst)[0];
    if (ignoring) {
      if (pending) await store.run({ table, op: "delete", filters: [["eq", "id", pending.id]] });
      return ignored(pending);
    }
    if (picked && pending) {
      if (!isDeposit && category) {
        await store.run({ table: "expenses", op: "update", filters: [["eq", "id", pending.id]], values: { category_id: category.id } });
        await used();
        return json(200, {
          recorded: true,
          updated: true,
          title,
          amount,
          category: categoryName,
          message: `${title} ${won(amount)}의 분류를 ${categoryName}(으)로 정했어요.`,
        });
      }
      return kept(title, amount, !isDeposit && categoryName ? ` '${categoryName}' 분류를 찾지 못했어요.` : "");
    }

    // 같은 알림이 두 번 오면 한 번만 적는다 (방금 2분 안에 같은 내용·금액·날짜로 적힌 줄)
    const same = recent
      .filter((r) => mine(r) && r[dateColumn] === spentOn && (r.created_at ?? "") >= since)
      .sort(newestFirst)[0];
    if (same) {
      if (!preview && !isDeposit && category && same.category_id == null) {
        await store.run({ table: "expenses", op: "update", filters: [["eq", "id", same.id]], values: { category_id: category.id } });
        await used();
        return json(200, {
          recorded: true,
          updated: true,
          title,
          amount,
          category: categoryName,
          message: `${title} ${won(amount)}의 분류를 ${categoryName}(으)로 정했어요.`,
        });
      }
      return json(200, { recorded: false, reason: "duplicate", message: "방금 같은 내용이 이미 기록됐어요." });
    }

    if (preview) {
      return json(200, {
        recorded: false,
        preview: true,
        as: askBoth ? "unknown" : isDeposit ? "income" : "expense",
        title,
        amount,
        date: spentOn,
        question: askBoth
          ? bothQuestion(title, amount)
          : isDeposit ? `${title} ${won(amount)} 입금 · 수입으로 적을까요?` : `${title} ${won(amount)} · 지출 분류`,
        choices: [...categories.map((c) => c.name), NO_CATEGORY, ...(askBoth ? [INCOME] : []), IGNORE],
      });
    }
    const categoryNote = !isDeposit && categoryName && !category
      ? ` '${categoryName}' 분류를 찾지 못해 분류 없이 적었어요.`
      : "";

    if (isDeposit) {
      await store.run({ table: "incomes", op: "insert", values: { title, amount, received_on: spentOn } });
      await used();
      return json(200, {
        recorded: true,
        as: "income",
        title,
        amount,
        received_on: spentOn,
        message: `${title} ${won(amount)} 입금을 수입으로 기록했어요.`,
        ...(ask && !picked
          ? { asked: true, question: `${title} ${won(amount)} 입금을 수입으로 적었어요 · 그대로 둘까요?`, choices: [NO_CATEGORY, IGNORE] }
          : {}),
      });
    }

    const methodName = methodOverride || (isWithdraw ? "" : `신용카드(${member.name})`);
    const method = methodName ? methods.find((m) => m.name === methodName) ?? null : null;
    await store.run({
      table: "expenses",
      op: "insert",
      values: {
        kind: "변동",
        title,
        amount,
        spent_on: spentOn,
        category_id: category?.id ?? null,
        payment_method_id: method?.id ?? null,
        author: member.name,
      },
    });
    await used();
    if (ask && !picked) await notifyLater(member, title, amount);
    return json(200, {
      recorded: true,
      title,
      amount,
      spent_on: spentOn,
      message: `${title} ${won(amount)}을 기록했어요.` + categoryNote,
      ...(ask && !picked
        ? { asked: true, question: `${title} ${won(amount)} 적었어요 · 지출 분류`, choices: [...categories.map((c) => c.name), NO_CATEGORY, IGNORE] }
        : {}),
    });
  };

  return async (req) => {
    if (req.method !== "POST") {
      return json(405, { recorded: false, reason: "method_not_allowed" });
    }
    try {
      const body = await req.json().catch(() => ({}));
      const header = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const token = String(body.token ?? "").trim() || (header.startsWith("gk_") ? header : "");

      if (await throttled(false)) {
        return json(429, {
          recorded: false,
          reason: "too_many_attempts",
          message: "열쇠가 여러 번 틀려서 잠시 막혔어요.",
        });
      }
      const { data: tokenRow } = token.startsWith("gk_")
        ? await admin.from("shortcut_tokens").select("*")
          .eq("token_hash", await sha256Hex(token)).maybeSingle()
        : { data: null };
      const badToken = () =>
        json(401, { recorded: false, reason: "bad_token", message: "단축어 열쇠가 맞지 않아요." });
      if (!tokenRow) {
        await throttled(true);
        return badToken();
      }
      const { data: member } = await admin.from("members").select("*")
        .eq("id", tokenRow.member_id).maybeSingle();
      // 구성원 연결이 끊긴 열쇠는 받지 않는다
      if (!member || member.user_id !== tokenRow.user_id) return badToken();
      const used = () =>
        admin.from("shortcut_tokens")
          .update({ last_used_at: new Date().toISOString() }).eq("id", tokenRow.id);

      let picked = String(body.category ?? "").trim();
      // '무시': 이 알림으로 먼저 적어 둔 줄이 있으면 지우고, 없으면 아무것도 적지 않는다
      const ignoring = picked === IGNORE;
      if (ignoring) picked = "";
      const preview = truthy(body.preview);
      // ask: 먼저 적고, 물을 것을 돌려 달라는 뜻
      const ask = truthy(body.ask);
      // 단축어가 마지막으로 다녀간 때와, 마지막으로 '먼저 물어본' 때를 남긴다 (폰의 단축어가 묻는 방식인지 알 수 있게)
      try {
        const now = new Date().toISOString();
        await admin.from("shortcut_tokens")
          .update({ last_seen_at: now, ...(preview || ask ? { last_asked_at: now } : {}) }).eq("id", tokenRow.id);
      } catch (e) {
        console.error("seen failed:", e.message);
      }

      const text = typeof body.text === "string" ? body.text.slice(0, 1000) : "";
      const parsed = parseCardAlert(text);
      const structured = body.amount != null && body.amount !== "";

      let amount;
      let title;
      // 들어온 돈인지 나간 돈인지 알 수 없는 알림: askBoth = 둘 다 고를 수 있게 묻는다, asIncome = 수입으로 적으라고 골랐다
      let askBoth = false;
      let asIncome = false;
      if (structured) {
        amount = parseAmount(body.amount);
        title = String(body.title ?? "").trim().slice(0, 60) || parsed.title;
      } else {
        if (parsed.kind === "cancel" || parsed.kind === "declined") {
          await remember(member.id, parsed.kind, text);
          return json(200, {
            recorded: false,
            reason: parsed.kind,
            message: parsed.kind === "cancel"
              ? "취소 알림이라 기록하지 않았어요. 앱에서 원래 기록을 지워 주세요."
              : "거절된 결제라 기록하지 않았어요.",
          });
        }
        if (parsed.kind === "card_bill") {
          await remember(member.id, parsed.kind, text);
          return json(200, {
            recorded: false,
            reason: "card_bill",
            message: "카드값 출금은 카드 결제와 겹쳐서 기록하지 않았어요.",
          });
        }
        if (parsed.kind === "other") {
          await remember(member.id, "not_a_payment", text);
          return json(200, {
            recorded: false,
            reason: "not_a_payment",
            message: "결제 알림이 아니라서 기록하지 않았어요.",
          });
        }
        if (parsed.kind === "unknown") {
          if (ignoring) return ignored(false);
          if (picked === INCOME) {
            asIncome = true;
            picked = "";
          } else if (!picked && (preview || ask)) {
            // 어느 쪽인지 몰라 먼저 적을 수 없다: 묻기만 하고, 물었다는 흔적으로 모양을 남긴다
            askBoth = true;
            if (ask) await remember(member.id, "asked_direction", text);
          } else if (!picked) {
            // 묻지 않는 예전 단축어: 어느 쪽인지 몰라서 적지 않고, 모양만 남긴다
            await remember(member.id, "unknown_direction", text);
            return json(200, {
              recorded: false,
              reason: "unknown_direction",
              message: "들어온 돈인지 나간 돈인지 알 수 없어서 기록하지 않았어요.",
            });
          }
        }
        amount = parsed.amount;
        title = String(body.title ?? "").trim().slice(0, 60) || parsed.title;
      }
      if (amount == null || amount <= 0 || amount > 1_000_000_000) {
        if (ignoring) return ignored(false);
        if (text) await remember(member.id, "no_amount", text);
        return json(422, { recorded: false, reason: "no_amount", message: "금액을 찾지 못했어요." });
      }
      const isDeposit = !structured && (parsed.kind === "deposit" || asIncome);
      const isWithdraw = !structured && (parsed.kind === "withdraw" || (parsed.kind === "unknown" && !asIncome));
      if (!title) title = askBoth ? "알림" : isDeposit ? "입금" : isWithdraw ? "출금" : "카드 결제";
      const spentOn = validDate(String(body.date ?? "")) ?? (text ? parsed.spent_on : todayKST());

      const memo = String(body.memo ?? "").trim().slice(0, 200) ||
        (text ? `알림: ${scrubAlert(text).slice(0, 180)}` : null);
      const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
      const attachSince = new Date(Date.now() - ATTACH_WINDOW_MS).toISOString();
      // 물을 것만 돌려주는 경우: 예전 방식의 preview, 또는 어느 쪽인지 몰라 먼저 적을 수 없는 알림
      const previewing = preview || askBoth;

      // 노션이 연결돼 있으면 노션에 적고 여기서 끝낸다
      let settings = null;
      try {
        settings = await loadSettings(admin);
      } catch (e) {
        console.error("settings read failed:", e.message);
      }
      if (settings?.ready) {
        try {
          return await viaNotion(settings, {
            member, preview: previewing, picked, amount, title, spentOn, isDeposit, isWithdraw, used, askBoth, ask, ignoring,
            methodOverride: String(body.payment_method ?? "").trim(),
          });
        } catch (e) {
          console.error("notion write failed:", e.code, e.status, e.message);
          return json(502, {
            recorded: false,
            reason: "notion_error",
            message: "노션에 적지 못했어요. 잠시 뒤 다시 해 주세요.",
          });
        }
      }

      // 분류: 이름으로 찾는다. 입금이면 수입 분류, 아니면 지출 분류.
      const table = isDeposit ? "incomes" : "expenses";
      const dateColumn = isDeposit ? "received_on" : "spent_on";
      const categoryKind = isDeposit ? "수입" : "지출";
      const categoryName = picked === NO_CATEGORY ? "" : picked;
      let categoryId = null;
      if (categoryName) {
        const { data } = await admin.from("categories").select("id")
          .eq("name", categoryName).eq("kind", categoryKind).maybeSingle();
        categoryId = data?.id ?? null;
      }

      // 이 알림으로 먼저 적어 둔, 아직 분류 없는 줄 (이틀 안): 뒤따라온 답(분류·무시)을 여기에 붙인다
      if (ignoring || picked) {
        if (!isDeposit) await answered(member, title, amount);
        let pendingQuery = admin.from(table).select("id, category_id")
          .eq("author", member.name).eq("amount", amount).eq("title", title)
          .is("category_id", null).gte("created_at", attachSince);
        pendingQuery = isDeposit ? pendingQuery.like("memo", "자동 기록%") : pendingQuery.eq("source", "shortcut");
        const { data: found } = await pendingQuery.order("created_at", { ascending: false }).limit(1);
        const pending = found?.[0] ?? null;
        if (ignoring) {
          if (pending) {
            const { error: delError } = await admin.from(table).delete().eq("id", pending.id);
            if (delError) {
              console.error("ignore delete failed:", delError.message);
              return serverError();
            }
          }
          return ignored(pending);
        }
        if (pending) {
          if (categoryId) {
            const { error: upError } = await admin.from(table)
              .update({ category_id: categoryId }).eq("id", pending.id);
            if (upError) {
              console.error("category update failed:", upError.message);
              return serverError();
            }
            await used();
            return json(200, {
              recorded: true,
              updated: true,
              title,
              amount,
              category: categoryName,
              message: `${title} ${won(amount)}의 분류를 ${categoryName}(으)로 정했어요.`,
            });
          }
          return kept(title, amount, categoryName ? ` '${categoryName}' 분류를 찾지 못했어요.` : "");
        }
      }

      // 같은 알림이 두 번 오면 한 번만 적는다 (묻는 것도 한 번만)
      let sameQuery = admin.from(table).select("id, category_id")
        .eq("author", member.name).eq("amount", amount).eq("title", title)
        .eq(dateColumn, spentOn).gte("created_at", since);
      if (!isDeposit) sameQuery = sameQuery.eq("source", "shortcut");
      const { data: same } = await sameQuery.order("created_at", { ascending: false }).limit(1);
      if (same?.length) {
        // 방금 분류 없이 적힌 줄에 분류가 뒤따라 왔으면, 한 줄 더 적지 않고 분류만 정한다
        if (!previewing && categoryId && same[0].category_id == null) {
          const { error: upError } = await admin.from(table)
            .update({ category_id: categoryId }).eq("id", same[0].id);
          if (upError) {
            console.error("category update failed:", upError.message);
            return serverError();
          }
          await used();
          return json(200, {
            recorded: true,
            updated: true,
            title,
            amount,
            category: categoryName,
            message: `${title} ${won(amount)}의 분류를 ${categoryName}(으)로 정했어요.`,
          });
        }
        return json(200, {
          recorded: false,
          reason: "duplicate",
          message: "방금 같은 내용이 이미 기록됐어요.",
        });
      }

      // 미리 보기: 아무것도 적지 않고, 무엇을 물을지만 돌려준다
      if (previewing) {
        return json(200, {
          recorded: false,
          preview: true,
          as: askBoth ? "unknown" : isDeposit ? "income" : "expense",
          title,
          amount,
          date: spentOn,
          question: askBoth ? bothQuestion(title, amount) : `${title} ${won(amount)} · ${categoryKind} 분류`,
          choices: [...(await categoryNames(categoryKind)), NO_CATEGORY, ...(askBoth ? [INCOME] : []), IGNORE],
        });
      }
      const categoryNote = categoryName && !categoryId
        ? ` '${categoryName}' 분류를 찾지 못해 분류 없이 적었어요.`
        : "";

      // 통장 입금은 수입으로 적는다
      if (isDeposit) {
        const { error: inError } = await admin.from("incomes").insert({
          title,
          amount,
          received_on: spentOn,
          category_id: categoryId,
          author: member.name,
          memo: memo ? `자동 기록 · ${memo}`.slice(0, 220) : "자동 기록",
        });
        if (inError) {
          console.error("income insert failed:", inError.message);
          return serverError();
        }
        await used();
        return json(200, {
          recorded: true,
          as: "income",
          title,
          amount,
          received_on: spentOn,
          message: `${title} ${won(amount)} 입금을 수입으로 기록했어요.` + categoryNote,
          ...(ask && !picked
            ? {
              asked: true,
              question: `${title} ${won(amount)} 입금을 수입으로 적었어요 · 수입 분류`,
              choices: [...(await categoryNames("수입")), NO_CATEGORY, IGNORE],
            }
            : {}),
        });
      }

      // 통장 출금은 결제방식을 비워 둔다(앱에서 고른다). 카드 결제는 본인 신용카드로 본다.
      const methodName = String(body.payment_method ?? "").trim() ||
        (isWithdraw ? "" : `신용카드(${member.name})`);
      const { data: method } = methodName
        ? await admin.from("payment_methods").select("id").eq("name", methodName).maybeSingle()
        : { data: null };

      const { error } = await admin.from("expenses").insert({
        kind: "변동",
        title,
        amount,
        spent_on: spentOn,
        category_id: categoryId,
        payment_method_id: method?.id ?? null,
        author: member.name,
        memo,
        source: "shortcut",
      });
      if (error) {
        console.error("insert failed:", error.message);
        return serverError();
      }
      await used();
      if (ask && !picked) await notifyLater(member, title, amount);
      return json(200, {
        recorded: true,
        title,
        amount,
        spent_on: spentOn,
        message: `${title} ${won(amount)}을 기록했어요.` + categoryNote,
        ...(ask && !picked
          ? {
            asked: true,
            question: `${title} ${won(amount)} 적었어요 · 지출 분류`,
            choices: [...(await categoryNames("지출")), NO_CATEGORY, IGNORE],
          }
          : {}),
      });
    } catch (e) {
      console.error("unhandled:", e.message);
      return serverError();
    }
  };
};
