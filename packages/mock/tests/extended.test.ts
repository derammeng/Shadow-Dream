import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MockBackend } from '../src/backend.js';
import type { OneBotEvent } from '@shadowdream/core';

function collect(backend: MockBackend): OneBotEvent[] {
  const events: OneBotEvent[] = [];
  backend.onEvent(event => events.push(event));
  return events;
}

const ctx = { source: 'internal' as const };
const SELF_ID = 10001;

async function call<T = unknown>(backend: MockBackend, action: string, params: Record<string, unknown> = {}): Promise<T> {
  return await backend.call(action, params, ctx) as T;
}

/** 事件联合类型在测试里按字段直接断言，避免为每个分支写冗长的类型收窄。 */
function last(events: OneBotEvent[]): any {
  return events[events.length - 1];
}

function hasRetcode(retcode: number, pattern?: RegExp): (error: unknown) => boolean {
  return (error: unknown) => {
    const err = error as { retcode?: number; message?: string };
    if (err.retcode !== retcode) return false;
    return pattern ? pattern.test(String(err.message ?? '')) : true;
  };
}

const NAPCAT_EXTENSION_ACTIONS = [
  'send_poke',
  'friend_poke',
  'group_poke',
  'create_group_file_folder',
  'delete_group_folder',
  'set_essence_msg',
  'delete_essence_msg',
  'get_essence_msg_list',
  'mark_msg_as_read',
  'mark_private_msg_as_read',
  'mark_group_msg_as_read',
  'set_friend_remark',
  'set_group_remark',
  'get_group_system_msg',
  'get_group_ignore_add_request',
  'set_group_portrait',
  'set_qq_profile',
  'set_qq_avatar',
];

test('NapCat 扩展 action 全部登记在 supportedActions 且可调用（戳一戳）', async () => {
  const backend = new MockBackend();
  const events = collect(backend);
  for (const action of NAPCAT_EXTENSION_ACTIONS) {
    assert.ok(backend.supportedActions.includes(action), `supportedActions 缺少 ${action}`);
  }
  assert.equal(new Set(backend.supportedActions).size, backend.supportedActions.length, 'supportedActions 不应重复');

  // 私聊戳一戳：默认目标是 user_id，不产生消息，只发 notify/poke。
  assert.equal(await call(backend, 'send_poke', { user_id: 20001 }), null);
  assert.deepEqual(
    { ...last(events) },
    {
      time: (last(events) as any).time,
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      user_id: SELF_ID,
      target_id: 20001,
    },
  );
  assert.equal((await call<any>(backend, 'get_friend_msg_history', { user_id: 20001 })).messages.length, 0);

  // friend_poke：可显式指定 target_id；非好友 1404；拒绝 group_id。
  assert.equal(await call(backend, 'friend_poke', { user_id: 20002, target_id: 20003 }), null);
  assert.equal((last(events) as any).target_id, 20003);
  assert.equal((last(events) as any).group_id, undefined);
  await assert.rejects(() => call(backend, 'friend_poke', { user_id: 40001 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'friend_poke', { user_id: 20002, group_id: 30001 }), hasRetcode(100));

  // 群戳一戳：target_id 缺省为 user_id；非成员（被戳者或显式目标）1404。
  assert.equal(await call(backend, 'send_poke', { group_id: 30001, user_id: 20002 }), null);
  assert.deepEqual(
    { ...last(events) },
    {
      time: (last(events) as any).time,
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      group_id: 30001,
      user_id: SELF_ID,
      target_id: 20002,
    },
  );
  assert.equal(await call(backend, 'send_poke', { group_id: 30001, user_id: 20002, target_id: 20001 }), null);
  assert.equal((last(events) as any).target_id, 20001);
  await assert.rejects(() => call(backend, 'send_poke', { group_id: 30001, user_id: 99999 }), hasRetcode(1404));
  await assert.rejects(
    () => call(backend, 'send_poke', { group_id: 30001, user_id: 20002, target_id: 99999 }),
    hasRetcode(1404),
  );
  await assert.rejects(() => call(backend, 'send_poke', { group_id: 404, user_id: 20002 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'send_poke', { user_id: 40001 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'send_poke', {}), hasRetcode(100));

  // group_poke：必须带 group_id；缺省 group_id 返回 100。
  assert.equal(await call(backend, 'group_poke', { group_id: 30002, user_id: 20001 }), null);
  assert.equal((last(events) as any).group_id, 30002);
  assert.equal((last(events) as any).target_id, 20001);
  await assert.rejects(() => call(backend, 'group_poke', { user_id: 20001 }), hasRetcode(100));

  // 纯 poke 消息段（可多个）：每个段一条通知，不存消息、返回 0。
  const before = events.length;
  const pokeOnly = await call<{ message_id: number }>(backend, 'send_group_msg', {
    group_id: 30001,
    message: [
      { type: 'poke', data: { id: '20001' } },
      { type: 'poke', data: { qq: '20002' } },
    ],
  });
  assert.equal(pokeOnly.message_id, 0);
  const pokes = events.slice(before);
  assert.equal(pokes.length, 2);
  assert.deepEqual(pokes.map((event: any) => event.target_id), [20001, 20002]);
  assert.ok(pokes.every((event: any) => event.group_id === 30001 && event.user_id === SELF_ID));
  await assert.rejects(() => call(backend, 'get_msg', { message_id: 0 }), hasRetcode(100));
});

test('精华消息：设置/查询/删除与 essence 通知', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const sent = await backend.simulate({
    message_type: 'group',
    group_id: 30001,
    user_id: 20002,
    message: [
      { type: 'text', data: { text: '重要通知' } },
      { type: 'face', data: { id: '1' } },
    ],
  }) as { message_id: number };
  const privateSent = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '私聊' });

  // 私聊消息不能设为精华。
  await assert.rejects(() => call(backend, 'set_essence_msg', { message_id: privateSent.message_id }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_essence_msg', { message_id: 999999 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_essence_msg', {}), hasRetcode(100));

  const setResult = await call(backend, 'set_essence_msg', { message_id: sent.message_id });
  assert.deepEqual(setResult, { result: 0, errMsg: '' });
  const addEvent: any = last(events);
  assert.equal(addEvent.post_type, 'notice');
  assert.equal(addEvent.notice_type, 'essence');
  assert.equal(addEvent.sub_type, 'add');
  assert.equal(addEvent.group_id, 30001);
  assert.equal(addEvent.user_id, 20002);
  assert.equal(addEvent.sender_id, 20002);
  assert.equal(addEvent.operator_id, SELF_ID);
  assert.equal(addEvent.message_id, sent.message_id);

  // 重复设置返回 100 且不重复发通知。
  const countAfterAdd = events.length;
  await assert.rejects(() => call(backend, 'set_essence_msg', { message_id: sent.message_id }), hasRetcode(100));
  assert.equal(events.length, countAfterAdd);

  const list = await call<any[]>(backend, 'get_essence_msg_list', { group_id: 30001 });
  assert.equal(list.length, 1);
  assert.equal(list[0].message_id, sent.message_id);
  assert.equal(list[0].msg_seq, sent.message_id);
  assert.equal(list[0].msg_random, 1_000_000 + sent.message_id);
  assert.equal(list[0].sender_id, 20002);
  assert.equal(list[0].sender_nick, '阿岚');
  assert.equal(list[0].operator_id, SELF_ID);
  assert.equal(list[0].operator_nick, '影梦');
  assert.equal(typeof list[0].operator_time, 'number');
  assert.deepEqual(list[0].content, [
    { type: 'text', data: { text: '重要通知' } },
    { type: 'face', data: { id: '1' } },
  ]);
  assert.equal(list[0].group_id, undefined, 'OB11 精华消息条目不包含 group_id');
  // content 是快照深拷贝。
  list[0].content[0].data.text = '被外部修改';
  const listAgain = await call<any[]>(backend, 'get_essence_msg_list', { group_id: 30001 });
  assert.equal(listAgain[0].content[0].data.text, '重要通知');
  assert.deepEqual(await call(backend, 'get_essence_msg_list', { group_id: 30002 }), []);
  assert.equal((await call<any[]>(backend, 'get_essence_msg_list')).length, 1);

  // 删除：发 delete 通知并清空列表；再次删除 1404。
  assert.deepEqual(await call(backend, 'delete_essence_msg', { message_id: sent.message_id }), { result: 0, errMsg: '' });
  const delEvent: any = last(events);
  assert.equal(delEvent.notice_type, 'essence');
  assert.equal(delEvent.sub_type, 'delete');
  assert.equal(delEvent.message_id, sent.message_id);
  assert.equal(delEvent.group_id, 30001);
  assert.equal(delEvent.sender_id, 20002);
  await assert.rejects(() => call(backend, 'delete_essence_msg', { message_id: sent.message_id }), hasRetcode(1404));
  assert.deepEqual(await call(backend, 'get_essence_msg_list', {}), []);
  await assert.rejects(() => call(backend, 'delete_essence_msg', {}), hasRetcode(100));

  // 用 group_id + msg_seq + msg_random 定位删除。
  await call(backend, 'set_essence_msg', { message_id: sent.message_id });
  await assert.rejects(
    () => call(backend, 'delete_essence_msg', { group_id: 30002, msg_seq: sent.message_id, msg_random: 1_000_000 + sent.message_id }),
    hasRetcode(1404),
  );
  assert.deepEqual(
    await call(backend, 'delete_essence_msg', {
      group_id: 30001,
      msg_seq: sent.message_id,
      msg_random: 1_000_000 + sent.message_id,
    }),
    { result: 0, errMsg: '' },
  );
  assert.deepEqual(await call(backend, 'get_essence_msg_list', {}), []);

  // simulate essence：同样校验重复与不存在，并更新精华列表。
  await call(backend, 'set_essence_msg', { message_id: sent.message_id });
  await assert.rejects(
    () => backend.simulate({
      post_type: 'notice',
      notice_type: 'essence',
      sub_type: 'add',
      group_id: 30001,
      message_id: sent.message_id,
    }),
    hasRetcode(100),
  );
  assert.equal(
    (await call<any[]>(backend, 'get_essence_msg_list', {})).length,
    1,
  );
  await backend.simulate({
    post_type: 'notice',
    notice_type: 'essence',
    sub_type: 'delete',
    group_id: 30001,
    message_id: sent.message_id,
  });
  assert.deepEqual(await call(backend, 'get_essence_msg_list', {}), []);
});

test('群系统消息与忽略请求：拒绝记录、重新申请、过滤与条数上限', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  // 加群申请：模拟显式 flag，拒绝后进入忽略列表。
  const req1 = await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 30001,
    user_id: 40001,
    comment: '申请入群',
    flag: 'mock-group-90',
  }) as any;
  assert.equal(req1.flag, 'mock-group-90');
  assert.equal(req1.post_type, 'request');
  const pending = await call<any[]>(backend, 'get_group_add_request', { flag: 'mock-group-90' });
  assert.equal(pending.length, 1);
  assert.deepEqual(
    { ...pending[0] },
    {
      flag: 'mock-group-90',
      sub_type: 'add',
      group_id: 30001,
      user_id: 40001,
      comment: '申请入群',
      time: pending[0].time,
    },
  );

  const beforeReject = events.length;
  assert.equal(
    await call(backend, 'set_group_add_request', { flag: 'mock-group-90', sub_type: 'add', approve: false }),
    null,
  );
  assert.equal(events.length, beforeReject, '拒绝加群请求不应发通知');
  assert.deepEqual(await call(backend, 'get_group_add_request', {}), []);
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-90', sub_type: 'add' }), hasRetcode(1404));

  const ignored = await call<any[]>(backend, 'get_group_ignore_add_request', {});
  assert.equal(ignored.length, 1);
  assert.deepEqual(
    { ...ignored[0] },
    {
      request_id: 90,
      invitor_uin: 40001,
      invitor_nick: 'mock-user-40001',
      group_id: 30001,
      message: '申请入群',
      group_name: '影梦开发组',
      checked: true,
      actor: SELF_ID,
      requester_nick: 'mock-user-40001',
    },
  );
  assert.deepEqual(await call(backend, 'get_group_ignore_add_request', { group_id: 30002 }), []);
  assert.deepEqual(await call(backend, 'get_group_ignore_add_request', { count: 0 }), ignored);

  // 重新模拟同一 flag：忽略记录作废，重新成为待处理申请。
  await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 30002,
    user_id: 40001,
    comment: '再试一次',
    flag: 'mock-group-90',
  });
  assert.deepEqual(await call(backend, 'get_group_ignore_add_request', {}), []);
  const req1Again = await call<any[]>(backend, 'get_group_add_request', { flag: 'mock-group-90' });
  assert.equal(req1Again[0].group_id, 30002);
  assert.equal(req1Again[0].comment, '再试一次');

  // 邀请请求：拒绝不进入忽略列表。
  await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'invite',
    group_id: 30001,
    user_id: 40002,
    comment: '邀请入群',
    flag: 'mock-group-91',
  });
  assert.equal(
    await call(backend, 'set_group_add_request', { flag: 'mock-group-91', sub_type: 'invite', approve: false }),
    null,
  );
  assert.deepEqual(await call(backend, 'get_group_ignore_add_request', {}), []);

  // 待处理数据的系统消息视图：邀请与加群分列，InvitedRequest 与 invited_requests 一致。
  await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 30001,
    user_id: 40003,
    comment: '加群',
    flag: 'mock-group-92',
  });
  await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'invite',
    group_id: 30002,
    user_id: 40004,
    comment: '邀请',
    flag: 'mock-group-93',
  });
  const system = await call<any>(backend, 'get_group_system_msg', {});
  assert.equal(system.join_requests.length, 2, '包含待处理的 90（30002）与 92');
  assert.equal(system.invited_requests.length, 1);
  assert.equal(system.invited_requests[0].request_id, 93);
  assert.equal(system.invited_requests[0].group_id, 30002);
  assert.equal(system.invited_requests[0].message, '邀请');
  assert.equal(system.invited_requests[0].checked, false);
  assert.equal(system.invited_requests[0].actor, 0);
  assert.equal(system.invited_requests[0].group_name, '夜航船');
  assert.deepEqual(system.InvitedRequest, system.invited_requests);
  assert.ok(system.join_requests.every((item: any) => item.checked === false && item.actor === 0));

  // count 分别截断各列表。
  const limited = await call<any>(backend, 'get_group_system_msg', { count: 1 });
  assert.equal(limited.join_requests.length, 1);
  assert.equal(limited.invited_requests.length, 1);
  assert.equal(limited.InvitedRequest.length, 1);

  // 同意加群申请（缺省 approve 为 true）：入群并发 group_increase/approve。
  const beforeApprove = events.length;
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-92', sub_type: 'add' }), null);
  const increase: any = last(events);
  assert.equal(events.length, beforeApprove + 1);
  assert.equal(increase.post_type, 'notice');
  assert.equal(increase.notice_type, 'group_increase');
  assert.equal(increase.sub_type, 'approve');
  assert.equal(increase.group_id, 30001);
  assert.equal(increase.operator_id, SELF_ID);
  assert.equal(increase.user_id, 40003);
  const members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.ok(members.some(member => member.user_id === 40003 && member.role === 'member'));
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-93', sub_type: 'add' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-93', sub_type: 'invite', approve: 'maybe' }), hasRetcode(100));
  // approve:'false' 字符串等价于拒绝邀请：无通知、不入群、不进入忽略列表。
  const membersBeforeInviteReject = await call<any[]>(backend, 'get_group_member_list', { group_id: 30002 });
  const eventsBeforeInviteReject = events.length;
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-93', sub_type: 'invite', approve: 'false' }), null);
  assert.equal(events.length, eventsBeforeInviteReject);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30002 })).length, membersBeforeInviteReject.length);
  assert.deepEqual(await call(backend, 'get_group_ignore_add_request', {}), []);
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-93', sub_type: 'invite' }), hasRetcode(1404));

  // 邀请同意路径：重新模拟并验证 sub_type 为 invite。
  await backend.simulate({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'invite',
    group_id: 30002,
    user_id: 40004,
    comment: '邀请2',
    flag: 'mock-group-94',
  });
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-94', sub_type: 'invite', approve: true }), null);
  const inviteNotice: any = last(events);
  assert.equal(inviteNotice.notice_type, 'group_increase');
  assert.equal(inviteNotice.sub_type, 'invite');
  assert.equal(inviteNotice.group_id, 30002);
  assert.equal(inviteNotice.operator_id, SELF_ID);
  assert.equal(inviteNotice.user_id, 40004);
  const members2 = await call<any[]>(backend, 'get_group_member_list', { group_id: 30002 });
  assert.ok(members2.some(member => member.user_id === 40004));

  // 好友请求与待处理视图隔离（get_group_system_msg 不包含好友请求）。
  await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40005, comment: '加好友', flag: 'mock-friend-90' });
  const systemAfter = await call<any>(backend, 'get_group_system_msg', {});
  assert.equal(systemAfter.join_requests.length, 1);
  // 邀请类请求（91 / 93 / 94）均已被拒绝或同意，不再有待处理的邀请。
  assert.equal(systemAfter.invited_requests.length, 0);
  assert.deepEqual(systemAfter.InvitedRequest, []);
  assert.ok(systemAfter.join_requests.every((item: any) => item.requester_nick !== 'mock-user-40005'));
});

test('已读标记：按消息/好友/群标记，并校验范围与存在性', async () => {
  const backend = new MockBackend();

  const p1 = ((await backend.simulate({ message_type: 'private', user_id: 20001, message: '收到1' })) as { message_id: number }).message_id;
  const p2 = (await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '发出' })).message_id;
  const p3 = (await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20002, message: '别的会话' })).message_id;
  const g1 = (await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '群1' })).message_id;
  const g2 = ((await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20002, message: '群2' })) as { message_id: number }).message_id;

  // 按 message_id：自动按消息所属会话写入标记。
  assert.equal(await call(backend, 'mark_msg_as_read', { message_id: p1 }), null);
  assert.equal(backend.getReadMarker('private', 20001), p1);
  assert.equal(await call(backend, 'mark_msg_as_read', { message_id: g1 }), null);
  assert.equal(backend.getReadMarker('group', 30001), g1);
  assert.equal(backend.getReadMarker('group', 30002), undefined);

  // 按 user_id / group_id：标记到该会话最新（最大 id）消息。
  assert.equal(await call(backend, 'mark_msg_as_read', { user_id: 20001 }), null);
  assert.equal(backend.getReadMarker('private', 20001), Math.max(p1, p2));
  assert.equal(await call(backend, 'mark_group_msg_as_read', { group_id: 30001 }), null);
  assert.equal(backend.getReadMarker('group', 30001), Math.max(g1, g2));
  assert.equal(await call(backend, 'mark_private_msg_as_read', { user_id: 20002 }), null);
  assert.equal(backend.getReadMarker('private', 20002), p3);

  // 显式 message_id 覆盖 user_id/group_id 的优先级。
  assert.equal(await call(backend, 'mark_private_msg_as_read', { message_id: p1, user_id: 20002 }), null);
  assert.equal(backend.getReadMarker('private', 20001), p1);
  assert.equal(backend.getReadMarker('private', 20002), p3);

  // 范围不匹配：私聊动作拒绝群消息，群聊动作拒绝私聊消息。
  await assert.rejects(() => call(backend, 'mark_private_msg_as_read', { message_id: g1 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'mark_group_msg_as_read', { message_id: p1 }), hasRetcode(100));
  // mark_msg_as_read 缺省参数与未知 id。
  await assert.rejects(() => call(backend, 'mark_msg_as_read', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'mark_msg_as_read', { message_id: 999999 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'mark_msg_as_read', { user_id: 99999 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'mark_group_msg_as_read', { group_id: 404 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'mark_private_msg_as_read', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'mark_group_msg_as_read', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'mark_private_msg_as_read', { group_id: 30001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'mark_group_msg_as_read', { user_id: 20001 }), hasRetcode(100));
});

test('好友/群备注、群头像、机器人资料与头像', async () => {
  const backend = new MockBackend();

  assert.equal(await call(backend, 'set_friend_remark', { user_id: 20001, remark: '  小梦备注  ' }), null);
  let friends = await call<any[]>(backend, 'get_friend_list');
  assert.equal(friends.find(friend => friend.user_id === 20001).remark, '小梦备注');
  await assert.rejects(() => call(backend, 'set_friend_remark', { user_id: 40001, remark: 'x' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_friend_remark', { user_id: 20001, remark: 123 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_friend_remark', { user_id: 20001 }), hasRetcode(100));

  assert.equal(await call(backend, 'set_group_remark', { group_id: 30001, remark: ' 开发群 ' }), null);
  assert.equal(backend.getGroupRemark(30001), '开发群');
  assert.equal(backend.getGroupRemark(30002), '');
  await assert.rejects(() => call(backend, 'set_group_remark', { group_id: 404, remark: 'x' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_group_remark', { group_id: 30001 }), hasRetcode(100));

  assert.deepEqual(
    await call(backend, 'set_group_portrait', { group_id: 30001, file: 'https://example.invalid/portrait.png' }),
    { result: 0, errMsg: '' },
  );
  assert.equal(backend.getGroupPortrait(30001), 'https://example.invalid/portrait.png');
  assert.equal(backend.getGroupPortrait(30002), undefined);
  await assert.rejects(() => call(backend, 'set_group_portrait', { group_id: 30001, file: '' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_group_portrait', { group_id: 404, file: 'x' }), hasRetcode(1404));

  assert.deepEqual(
    await call(backend, 'set_qq_profile', { nickname: ' 新影梦 ', personal_note: '一句签名', sex: 1 }),
    { result: 0, errMsg: '' },
  );
  assert.equal(backend.getSelfInfo().nickname, '新影梦');
  assert.equal(backend.getSelfInfo().user_id, SELF_ID);
  assert.deepEqual(backend.getSelfProfile(), {
    nickname: '新影梦',
    personal_note: '一句签名',
    sex: 1,
    avatar: '',
  });
  // 群成员列表里的机器人昵称/名片同步（原名片为 '影梦' 的旧昵称 → 新昵称）。
  for (const groupId of [30001, 30002]) {
    const selfMember = await call<any>(backend, 'get_group_member_info', { group_id: groupId, user_id: SELF_ID });
    assert.equal(selfMember.nickname, '新影梦');
    assert.equal(selfMember.card, '新影梦');
  }
  // 群历史里的发送者使用同步后的昵称。
  const groupSent = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30002, message: '后改的名字' });
  const groupMsg = await call<any>(backend, 'get_msg', { message_id: groupSent.message_id });
  assert.equal(groupMsg.sender.nickname, '新影梦');

  await assert.rejects(() => call(backend, 'set_qq_profile', { nickname: '' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_qq_profile', { nickname: 'x', sex: 9 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_qq_profile', { nickname: 'x', personal_note: 5 }), hasRetcode(100));
  // 校验失败不改变已有资料。
  assert.equal(backend.getSelfProfile().nickname, '新影梦');
  assert.equal(backend.getSelfProfile().sex, 1);

  assert.equal(await call(backend, 'set_qq_avatar', { file: 'https://example.invalid/avatar.png' }), null);
  assert.equal(backend.getSelfProfile().avatar, 'https://example.invalid/avatar.png');
  await assert.rejects(() => call(backend, 'set_qq_avatar', { file: '' }), hasRetcode(100));
});

test('群文件目录：创建/同名冲突/归类/自动建目录/删除目录与文件', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  await assert.rejects(() => call(backend, 'create_group_file_folder', { group_id: 30001, name: '  ' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'create_group_file_folder', { group_id: 404, name: '资料' }), hasRetcode(1404));
  const created = await call<any>(backend, 'create_group_file_folder', { group_id: 30001, name: '资料' });
  assert.deepEqual(created.result, { result: 0, errMsg: '' });
  assert.equal(created.groupItem.length, 1);
  const folder = created.groupItem[0];
  assert.equal(folder.folder_id, 'mock-folder-1');
  assert.equal(folder.folder_name, '资料');
  assert.equal(folder.creator, SELF_ID);
  assert.equal(folder.creator_name, '影梦');
  assert.equal(folder.total_file_count, 0);
  await assert.rejects(() => call(backend, 'create_group_file_folder', { group_id: 30001, name: '资料' }), hasRetcode(100));

  // 上传到已存在目录。
  assert.equal(
    await call(backend, 'upload_group_file', {
      group_id: 30001,
      file: 'guide.pdf',
      name: '指南.pdf',
      folder: 'mock-folder-1',
      file_size: 1234,
    }),
    null,
  );
  const uploadNotice: any = last(events);
  assert.equal(uploadNotice.notice_type, 'group_upload');
  assert.deepEqual(uploadNotice.file, { id: 'mock-file-1', name: '指南.pdf', size: 1234, busid: 102 });

  // 根目录：只有目录，没有文件；目录 total_file_count 实时统计。
  let root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.deepEqual(root.files, []);
  assert.equal(root.folders.length, 1);
  assert.equal(root.folders[0].folder_id, 'mock-folder-1');
  assert.equal(root.folders[0].total_file_count, 1);

  const inFolder = await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'mock-folder-1' });
  assert.equal(inFolder.files.length, 1);
  assert.deepEqual({ ...inFolder.files[0] }, {
    file_id: 'mock-file-1',
    file_name: '指南.pdf',
    busid: 102,
    file_size: 1234,
    upload_time: inFolder.files[0].upload_time,
    dead_time: inFolder.files[0].upload_time + 7 * 24 * 3600,
    modify_time: inFolder.files[0].upload_time,
    download_times: 0,
    uploader: SELF_ID,
    uploader_name: '影梦',
  });
  assert.deepEqual(inFolder.folders, []);
  assert.deepEqual(
    await call(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'mock-folder-404' }),
    { files: [], folders: [] },
  );
  // 缺省 folder_id 与 '/' 等价于根目录。
  assert.deepEqual(await call(backend, 'get_group_files_by_folder', { group_id: 30001 }), root);
  assert.deepEqual(await call(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: '/' }), root);

  // 根目录上传 + 系统信息统计。
  await call(backend, 'upload_group_file', { group_id: 30001, file: 'notes.txt', name: '笔记.txt', size: 100 });
  root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.equal(root.files.length, 1);
  assert.equal(root.files[0].file_id, 'mock-file-2');
  assert.equal(root.files[0].file_size, 100);
  let info = await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 });
  assert.deepEqual(info, {
    file_count: 2,
    limit_count: 10000,
    used_space: 1334,
    total_space: 10 * 1024 * 1024 * 1024,
  });
  assert.deepEqual(
    await call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-2' }),
    { url: 'mock://group-file/mock-file-2' },
  );
  await assert.rejects(() => call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-404' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_file_url', { group_id: 30001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 30001, file: 'x', name: '' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 404, file: 'x', name: 'y' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 30001, file: '', name: 'y' }), hasRetcode(100));

  // 删除根目录文件。
  assert.equal(await call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-2' }), null);
  await assert.rejects(() => call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-2' }), hasRetcode(1404));
  root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.deepEqual(root.files, []);
  assert.equal((await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 })).file_count, 1);

  // 未知 folder id 上传时自动创建目录（folder_name 或 folder id 作为目录名）。
  await call(backend, 'upload_group_file', {
    group_id: 30001,
    file: 'auto.bin',
    name: '自动.txt',
    folder: 'custom-folder',
    folder_name: '自定义',
    file_size: 6,
  });
  root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.equal(root.folders.length, 2);
  const autoFolder = root.folders.find((item: any) => item.folder_id === 'custom-folder');
  assert.equal(autoFolder.folder_name, '自定义');
  assert.equal(autoFolder.total_file_count, 1);
  assert.equal(
    (await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'custom-folder' })).files[0].file_name,
    '自动.txt',
  );

  // 删除目录：连同目录内文件一并删除；其余目录/文件保留。
  assert.deepEqual(
    await call(backend, 'delete_group_folder', { group_id: 30001, folder_id: 'mock-folder-1' }),
    { retCode: 0, retMsg: '', clientWording: '' },
  );
  await assert.rejects(() => call(backend, 'delete_group_folder', { group_id: 30001, folder_id: 'mock-folder-1' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'delete_group_folder', { group_id: 30001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'delete_group_folder', { group_id: 404, folder_id: 'mock-folder-1' }), hasRetcode(1404));
  root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.equal(root.folders.length, 1);
  assert.equal(root.folders[0].folder_id, 'custom-folder');
  assert.deepEqual(
    await call(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'mock-folder-1' }),
    { files: [], folders: [] },
  );
  info = await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 });
  assert.equal(info.file_count, 1);
  assert.equal(info.used_space, 6);

  // 群文件不影响其他群。
  assert.deepEqual(await call(backend, 'get_group_root_files', { group_id: 30002 }), { files: [], folders: [] });
  assert.equal((await call<any>(backend, 'get_group_file_system_info', { group_id: 30002 })).file_count, 0);
});

test('simulate 扩展通知：notify/title、notify/group_name、notify/gray_tip 与错误校验', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const titleEvent: any = await backend.simulate({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'title',
    group_id: 30001,
    user_id: 20002,
    title: '头衔：夜航',
  });
  assert.equal(titleEvent.post_type, 'notice');
  assert.equal(titleEvent.notice_type, 'notify');
  assert.equal(titleEvent.sub_type, 'title');
  assert.equal(titleEvent.group_id, 30001);
  assert.equal(titleEvent.user_id, 20002);
  assert.equal(titleEvent.title, '头衔：夜航');
  assert.equal(titleEvent.self_id, SELF_ID);
  assert.equal(typeof titleEvent.time, 'number');
  assert.deepEqual(events[events.length - 1], titleEvent);
  const member = await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20002 });
  assert.equal(member.title, '头衔：夜航');

  const nameEvent: any = await backend.simulate({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'group_name',
    group_id: 30001,
    name_new: '影梦开发组·改',
  });
  assert.equal(nameEvent.notice_type, 'notify');
  assert.equal(nameEvent.sub_type, 'group_name');
  assert.equal(nameEvent.user_id, SELF_ID, '未给 user_id 时默认机器人自己');
  assert.equal(nameEvent.op_id, SELF_ID, '未给 op_id 时默认与 user_id 相同');
  assert.equal(nameEvent.name_new, '影梦开发组·改');
  assert.equal((await call<any>(backend, 'get_group_info', { group_id: 30001 })).group_name, '影梦开发组·改');

  const tipEvent: any = await backend.simulate({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'gray_tip',
    group_id: 30001,
    user_id: 20001,
    content: '小梦 拍了拍 阿岚',
    message_id: 5,
    busi_id: 'tip-1',
    raw_info: '{"a":1}',
  });
  assert.equal(tipEvent.notice_type, 'notify');
  assert.equal(tipEvent.sub_type, 'gray_tip');
  assert.equal(tipEvent.content, '小梦 拍了拍 阿岚');
  assert.equal(tipEvent.message_id, 5);
  assert.equal(tipEvent.busi_id, 'tip-1');
  assert.equal(tipEvent.raw_info, '{"a":1}');
  // 可省略 content / message_id / busi_id / raw_info。
  const tipDefault: any = await backend.simulate({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'gray_tip',
    group_id: 30001,
    user_id: 20001,
  });
  assert.equal(tipDefault.content, '');
  assert.equal(tipDefault.message_id, 0);
  assert.equal(tipDefault.busi_id, '');
  assert.equal(tipDefault.raw_info, '');
  // group_id 可省略（对应 core 的 GrayTipNotice.group_id?）。
  const tipPrivate: any = await backend.simulate({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'gray_tip',
    user_id: 20001,
    content: '私聊灰条',
  });
  assert.equal(tipPrivate.group_id, undefined);
  assert.equal(tipPrivate.user_id, 20001);

  // 校验：缺字段 / 空名称 / 未知群 / 未知子类型。
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'group_name', group_id: 30001, name_new: '' }), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'group_name', group_id: 404, name_new: 'x' }), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'title', group_id: 404, user_id: 20001 }), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'title', user_id: 20001 } as any), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'gray_tip', group_id: 404, user_id: 20001 }), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'nope', group_id: 30001 } as any), hasRetcode(100));
});

test('send_poke 动作与消息段 poke 的差异：动作不存消息，混合消息段按普通消息保存', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  // 混合消息：poke 作为普通段保存，不触发 notify/poke。
  const mixed = await call<{ message_id: number }>(backend, 'send_private_msg', {
    user_id: 20001,
    message: [
      { type: 'text', data: { text: '戳你' } },
      { type: 'poke', data: { id: '20001' } },
    ],
  });
  assert.ok(mixed.message_id > 0);
  assert.equal(events.filter(event => event.post_type === 'notice').length, 0);
  const stored = await call<any>(backend, 'get_msg', { message_id: mixed.message_id });
  assert.equal(stored.message.length, 2);
  assert.equal(stored.message[1].type, 'poke');
  assert.equal(stored.message[1].data.id, '20001');
});

test('send_forward_msg 无前缀别名：按 message_type / group_id / user_id 分派', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const privateSent = await call<any>(backend, 'send_forward_msg', {
    message_type: 'private',
    user_id: 20001,
    messages: [{ type: 'node', data: { user_id: 20002, nickname: '阿岚', content: '私聊转发' } }],
  });
  assert.equal(typeof privateSent.message_id, 'number');
  const storedPrivate = await call<any>(backend, 'get_msg', { message_id: privateSent.message_id });
  assert.equal(storedPrivate.message_type, 'private');
  assert.equal(storedPrivate.target_id, 20001);
  assert.equal(storedPrivate.message[0].type, 'forward');
  const forwardId = storedPrivate.message[0].data.id;
  assert.match(forwardId, /^mock-forward-\d+$/);
  const forwarded = await call<any>(backend, 'get_forward_msg', { id: forwardId });
  assert.equal(forwarded.messages.length, 1);
  assert.equal(forwarded.messages[0].sender.user_id, 20002);
  assert.equal(forwarded.messages[0].message[0].data.text, '私聊转发');

  // 不带 message_type：group_id 存在按群聊；否则按 user_id 私聊。
  const groupSent = await call<any>(backend, 'send_forward_msg', {
    group_id: 30001,
    messages: [{ type: 'node', data: { user_id: 20001, nickname: '小梦', content: '群转发' } }],
  });
  const storedGroup = await call<any>(backend, 'get_msg', { message_id: groupSent.message_id });
  assert.equal(storedGroup.message_type, 'group');
  assert.equal(storedGroup.group_id, 30001);
  assert.equal(storedGroup.target_id, undefined);
  const sentNotices = events.filter(event => event.post_type === 'message_sent');
  assert.equal(sentNotices.length, 2);

  const autoPrivate = await call<any>(backend, 'send_forward_msg', {
    user_id: 20002,
    messages: [{ type: 'node', data: { user_id: 20001, nickname: '小梦', content: '自动私聊' } }],
  });
  assert.equal((await call<any>(backend, 'get_msg', { message_id: autoPrivate.message_id })).message_type, 'private');

  // 参数校验：无 messages / 无任何会话标识 / 未知群。
  await assert.rejects(() => call(backend, 'send_forward_msg', { user_id: 20001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'send_forward_msg', { messages: [{ type: 'node', data: { content: 'x' } }] }), hasRetcode(100));
  await assert.rejects(
    () => call(backend, 'send_forward_msg', { group_id: 404, messages: [{ type: 'node', data: { content: 'x' } }] }),
    hasRetcode(1404),
  );
});

test('set_group_name / set_group_special_title 成功后发出 notify/group_name 与 notify/title', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  assert.equal(await call(backend, 'set_group_name', { group_id: 30001, group_name: ' 新群名 ' }), null);
  const nameNotice: any = last(events);
  assert.equal(nameNotice.post_type, 'notice');
  assert.equal(nameNotice.notice_type, 'notify');
  assert.equal(nameNotice.sub_type, 'group_name');
  assert.equal(nameNotice.group_id, 30001);
  assert.equal(nameNotice.user_id, SELF_ID);
  assert.equal(nameNotice.op_id, SELF_ID);
  assert.equal(nameNotice.name_new, '新群名');
  assert.equal(typeof nameNotice.time, 'number');
  assert.equal((await call<any>(backend, 'get_group_info', { group_id: 30001 })).group_name, '新群名');

  // 空群名失败时不发通知、也不改状态。
  const beforeFail = events.length;
  await assert.rejects(() => call(backend, 'set_group_name', { group_id: 30001, group_name: '   ' }), hasRetcode(100));
  assert.equal(events.length, beforeFail);
  assert.equal((await call<any>(backend, 'get_group_info', { group_id: 30001 })).group_name, '新群名');

  assert.equal(
    await call(backend, 'set_group_special_title', { group_id: 30001, user_id: 20002, special_title: '头衔：夜航' }),
    null,
  );
  const titleNotice: any = last(events);
  assert.equal(titleNotice.post_type, 'notice');
  assert.equal(titleNotice.notice_type, 'notify');
  assert.equal(titleNotice.sub_type, 'title');
  assert.equal(titleNotice.group_id, 30001);
  assert.equal(titleNotice.user_id, 20002);
  assert.equal(titleNotice.title, '头衔：夜航');
  assert.equal((await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20002 })).title, '头衔：夜航');

  // 清空头衔（缺省 special_title）也会发 title 事件，title 为空串。
  assert.equal(await call(backend, 'set_group_special_title', { group_id: 30001, user_id: 20002 }), null);
  assert.equal((last(events) as any).sub_type, 'title');
  assert.equal((last(events) as any).title, '');
  assert.equal((await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20002 })).title, '');

  // 非成员失败不发通知。
  const beforeMissing = events.length;
  await assert.rejects(
    () => call(backend, 'set_group_special_title', { group_id: 30001, user_id: 99999, special_title: 'x' }),
    hasRetcode(1404),
  );
  assert.equal(events.length, beforeMissing);
});

test('supportedActions 与 call() 的 dispatch 一一对应，且全部可达（无 1401）', async () => {
  const backend = new MockBackend();
  // 直接读取源码取 call() 的 case 标签：测试在 dist-test/tests 下运行，源码在 ../../src/backend.ts。
  const source = readFileSync(new URL('../../src/backend.ts', import.meta.url), 'utf8');
  const callStart = source.indexOf('async call(');
  const callEnd = source.indexOf('/** 供 CLI 使用的只读快照。 */');
  assert.ok(callStart >= 0 && callEnd > callStart, '未找到 call() 方法范围');
  const dispatched = [...source.slice(callStart, callEnd).matchAll(/case '([a-z0-9_]+)':/g)].map(match => match[1]);
  const supported = [...backend.supportedActions].sort();
  assert.equal(new Set(supported).size, supported.length, 'supportedActions 不应重复');
  assert.deepEqual(supported, [...dispatched].sort(), 'supportedActions 与 call() 的 case 必须完全一致');
  assert.ok(supported.length >= 68, `官方 38 项 + 扩展动作应不少于 68 项，当前 ${supported.length}`);

  // 逐个用空参数调用：必须进入具体处理分支（抛校验错误或正常返回均可），不能落到 default 的 1401。
  for (const action of backend.supportedActions) {
    try {
      await call(backend, action, {});
    } catch (error) {
      const err = error as { retcode?: number; message?: string };
      assert.notEqual(err.retcode, 1401, `${action} 未被 call() 分发：${String(err.message ?? '')}`);
    }
  }
});
