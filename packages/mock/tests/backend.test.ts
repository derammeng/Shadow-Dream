import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MockBackend } from '../src/backend.js';
import type { OneBotEvent } from '@shadowdream/core';

function collect(backend: MockBackend): OneBotEvent[] {
  const events: OneBotEvent[] = [];
  backend.onEvent(event => events.push(event));
  return events;
}

const ctx = { source: 'internal' as const };

async function call<T = unknown>(backend: MockBackend, action: string, params: Record<string, unknown> = {}): Promise<T> {
  return await backend.call(action, params, ctx) as T;
}

function hasRetcode(retcode: number, pattern?: RegExp): (error: unknown) => boolean {
  return (error: unknown) => {
    const err = error as { retcode?: number; message?: string };
    if (err.retcode !== retcode) return false;
    return pattern ? pattern.test(String(err.message ?? '')) : true;
  };
}

// 事件联合类型在测试里按字段直接断言，避免为每个分支写冗长的类型收窄。
function last(events: OneBotEvent[]): any {
  return events[events.length - 1];
}

test('发送群消息并读回', async () => {
  const backend = new MockBackend();
  const events = collect(backend);
  const result = await backend.call('send_group_msg', {
    group_id: 30001,
    message: [
      { type: 'text', data: { text: '你好' } },
      { type: 'at', data: { qq: '20001' } },
    ],
  }, { source: 'internal' }) as { message_id: number };

  assert.equal(typeof result.message_id, 'number');
  assert.equal(events.length, 1);
  assert.equal(events[0]?.post_type, 'message_sent');

  const message = await backend.call('get_msg', { message_id: result.message_id }, { source: 'internal' }) as {
    group_id: number;
    message: Array<{ type: string; data: Record<string, unknown> }>;
  };
  assert.equal(message.group_id, 30001);
  assert.equal(message.message[0]?.data.text, '你好');
  assert.equal(message.message[1]?.type, 'at');
});

test('撤回消息产生 group_recall 通知', async () => {
  const backend = new MockBackend();
  const events = collect(backend);
  const sent = await backend.call('send_group_msg', {
    group_id: 30001,
    message: '待撤回',
  }, { source: 'internal' }) as { message_id: number };

  await backend.call('delete_msg', { message_id: sent.message_id }, { source: 'internal' });
  const recall = events.find(event => event.post_type === 'notice' && event.notice_type === 'group_recall');
  assert.ok(recall);
  assert.equal(recall?.message_id, sent.message_id);
});

test('模拟群消息：成员使用成员名片，陌生人走匿名', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  await backend.simulate({
    message_type: 'group',
    group_id: 30001,
    user_id: 20001,
    message: '我是小梦',
  });
  await backend.simulate({
    message_type: 'group',
    group_id: 30001,
    user_id: 99999,
    message: '我是路人',
    nickname: '路人甲',
  });

  const first = events[0];
  const second = events[1];
  assert.equal(first?.post_type, 'message');
  if (first?.post_type === 'message') {
    assert.equal(first.sender.card, '梦梦');
    assert.equal(first.sub_type, 'normal');
  }
  if (second?.post_type === 'message') {
    assert.equal(second.sub_type, 'anonymous');
    assert.equal(second.sender.nickname, '路人甲');
  }
});

test('禁言、管理员和踢人动作改变群状态', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  await backend.call('set_group_ban', { group_id: 30001, user_id: 20002, duration: 60 }, { source: 'internal' });
  await backend.call('set_group_admin', { group_id: 30001, user_id: 20002, enable: true }, { source: 'internal' });
  await backend.call('set_group_kick', { group_id: 30001, user_id: 30004 }, { source: 'internal' });

  const notices = events.filter(event => event.post_type === 'notice');
  assert.ok(notices.some(event => event.notice_type === 'group_ban' && event.sub_type === 'ban'));
  assert.ok(notices.some(event => event.notice_type === 'group_admin' && event.sub_type === 'set'));
  assert.ok(notices.some(event => event.notice_type === 'group_decrease' && event.sub_type === 'kick'));

  const members = await backend.call('get_group_member_list', { group_id: 30001 }, { source: 'internal' }) as Array<{ user_id: number; role: string }>;
  assert.equal(members.some(member => member.user_id === 30004), false);
  assert.equal(members.find(member => member.user_id === 20002)?.role, 'admin');
});

test('未实现的 action 返回 1401', async () => {
  const backend = new MockBackend();
  await assert.rejects(
    () => backend.call('send_telegram_msg', {}, { source: 'internal' }),
    (error: unknown) => (error as { retcode?: number }).retcode === 1401,
  );
});

const OFFICIAL_ACTIONS = [
  'send_private_msg',
  'send_group_msg',
  'send_msg',
  'delete_msg',
  'get_msg',
  'get_forward_msg',
  'send_like',
  'set_group_kick',
  'set_group_ban',
  'set_group_anonymous_ban',
  'set_group_whole_ban',
  'set_group_admin',
  'set_group_anonymous',
  'set_group_card',
  'set_group_name',
  'set_group_leave',
  'set_group_special_title',
  'set_friend_add_request',
  'set_group_add_request',
  'get_login_info',
  'get_stranger_info',
  'get_friend_list',
  'get_group_info',
  'get_group_list',
  'get_group_member_info',
  'get_group_member_list',
  'get_group_honor_info',
  'get_cookies',
  'get_csrf_token',
  'get_credentials',
  'get_record',
  'get_image',
  'can_send_image',
  'can_send_record',
  'get_status',
  'get_version_info',
  'set_restart',
  'clean_cache',
];

// 由 core 在进入后端前统一处理的 action，mock 不必实现 call() 分支。
const CORE_HANDLED_ACTIONS = new Set([
  'get_login_info',
  'get_cookies',
  'get_csrf_token',
  'get_credentials',
  'can_send_image',
  'can_send_record',
  'get_status',
  'get_version_info',
]);

test('mock 覆盖全部官方 OneBot 11 action（core 处理的除外），且无重复', () => {
  const backend = new MockBackend();
  const supported = new Set(backend.supportedActions);
  for (const action of OFFICIAL_ACTIONS) {
    if (CORE_HANDLED_ACTIONS.has(action)) continue;
    assert.ok(supported.has(action), `supportedActions 缺少官方 action：${action}`);
  }
  // 合并转发与请求查询是官方扩展/新增能力，也在列表中。
  for (const action of ['send_private_forward_msg', 'send_group_forward_msg', 'get_friend_add_request', 'get_group_add_request']) {
    assert.ok(supported.has(action), `supportedActions 缺少 action：${action}`);
  }
  assert.equal(new Set(backend.supportedActions).size, backend.supportedActions.length, 'supportedActions 不应有重复项');
});

test('群匿名开关与匿名禁言约束陌生人的模拟群消息', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  // 30001 默认开启匿名：陌生人以稳定 flag 匿名发言，昵称缺省为 群友<id>。
  const first = await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88888, message: '匿名冒泡' });
  assert.equal(typeof (first as { message_id: number }).message_id, 'number');
  const anon = last(events);
  assert.equal(anon.post_type, 'message');
  assert.equal(anon.message_type, 'group');
  assert.equal(anon.sub_type, 'anonymous');
  assert.equal(anon.sender.user_id, 88888);
  assert.equal(anon.sender.nickname, '群友88888');
  assert.deepEqual(anon.anonymous, { id: 0, name: '群友88888', flag: 'mock-anon-88888' });

  // 显式 anonymous_flag 与 anonymous 对象（{ flag }）均可指定匿名身份。
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88889, message: '带 flag', anonymous_flag: 'flag-explicit' } as never);
  assert.equal(last(events).anonymous.flag, 'flag-explicit');
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88890, message: '对象 flag', anonymous: { flag: 'flag-obj' } } as never);
  assert.equal(last(events).anonymous.flag, 'flag-obj');

  // 关闭匿名开关：陌生人被拒（102），群成员照常发言。
  assert.equal(await call(backend, 'set_group_anonymous', { group_id: 30001, enable: false }), null);
  await assert.rejects(
    () => backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88888, message: '不能匿名了' }),
    hasRetcode(102, /匿名/),
  );
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20001, message: '成员照常' });
  assert.equal(last(events).post_type, 'message');
  assert.equal(last(events).sub_type, 'normal');
  assert.equal(last(events).sender.card, '梦梦');
  await assert.rejects(() => call(backend, 'set_group_anonymous', { group_id: 99999, enable: false }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_group_anonymous', { group_id: 30001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_group_anonymous', { group_id: 30001, enable: 'maybe' }), hasRetcode(100));
  assert.equal(await call(backend, 'set_group_anonymous', { group_id: 30001, enable: true }), null);

  // 匿名禁言：duration 缺省 1800 秒；发通用 group_ban（user_id=0，operator=SELF）。
  const beforeBan = events.length;
  assert.equal(await call(backend, 'set_group_anonymous_ban', { group_id: 30001, anonymous_flag: 'flag-explicit' }), null);
  assert.equal(events.length, beforeBan + 1);
  const banEvent = last(events);
  assert.equal(banEvent.post_type, 'notice');
  assert.equal(banEvent.notice_type, 'group_ban');
  assert.equal(banEvent.sub_type, 'ban');
  assert.equal(banEvent.group_id, 30001);
  assert.equal(banEvent.user_id, 0);
  assert.equal(banEvent.operator_id, 10001);
  assert.equal(banEvent.duration, 1800);
  assert.equal(banEvent.self_id, 10001);
  assert.equal(typeof banEvent.time, 'number');

  await assert.rejects(
    () => backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88889, message: '被禁言', anonymous_flag: 'flag-explicit' }),
    hasRetcode(102, /禁言/),
  );
  // 其他匿名身份仍可发言。
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88891, message: '换一个 flag', anonymous_flag: 'flag-other' });
  assert.equal(last(events).post_type, 'message');

  // 通过 anonymous 对象传入 flag，duration=0 解禁并回 lift_ban。
  const beforeLift = events.length;
  assert.equal(await call(backend, 'set_group_anonymous_ban', { group_id: 30001, anonymous: { flag: 'flag-explicit' }, duration: 0 }), null);
  const liftEvent = last(events);
  assert.equal(events.length, beforeLift + 1);
  assert.equal(liftEvent.notice_type, 'group_ban');
  assert.equal(liftEvent.sub_type, 'lift_ban');
  assert.equal(liftEvent.user_id, 0);
  assert.equal(liftEvent.duration, 0);
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88889, message: '解禁了', anonymous_flag: 'flag-explicit' });
  assert.equal(last(events).anonymous.flag, 'flag-explicit');

  // 其它写法：anonymous 字符串；非法参数。
  assert.equal(await call(backend, 'set_group_anonymous_ban', { group_id: 30001, anonymous: 'flag-obj', duration: 60 }), null);
  assert.equal(last(events).duration, 60);
  await assert.rejects(
    () => backend.simulate({ message_type: 'group', group_id: 30001, user_id: 88890, message: '也禁言', anonymous: { flag: 'flag-obj' } } as never),
    hasRetcode(102),
  );
  await assert.rejects(() => call(backend, 'set_group_anonymous_ban', { group_id: 30001, duration: 10 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_group_anonymous_ban', { group_id: 30001, anonymous_flag: 'x', duration: -1 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_group_anonymous_ban', { group_id: 404, anonymous_flag: 'x' }), hasRetcode(1404));
});

test('好友请求：模拟入队、查询、同意加好友并发 friend_add，拒绝静默移除', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const request = await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40001, comment: '加个好友' });
  assert.equal((request as any).post_type, 'request');
  assert.equal((request as any).request_type, 'friend');
  assert.equal((request as any).flag, 'mock-friend-1');
  assert.equal((request as any).user_id, 40001);
  assert.equal((request as any).comment, '加个好友');
  assert.equal((request as any).self_id, 10001);
  assert.equal(typeof (request as any).time, 'number');

  const pending = await call<any[]>(backend, 'get_friend_add_request', {});
  assert.equal(pending.length, 1);
  assert.equal(pending[0].flag, 'mock-friend-1');
  assert.equal(pending[0].user_id, 40001);
  assert.equal(pending[0].comment, '加个好友');
  assert.equal(typeof pending[0].time, 'number');
  assert.deepEqual(await call<any[]>(backend, 'get_friend_add_request', { user_id: 40002 }), []);
  assert.equal((await call<any[]>(backend, 'get_friend_add_request', { flag: 'mock-friend-1' })).length, 1);
  assert.equal((await call<any[]>(backend, 'get_friend_add_request', { flag: 'missing' })).length, 0);
  // 未同意前不是好友。
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).some(friend => friend.user_id === 40001), false);

  const beforeApprove = events.length;
  assert.equal(await call(backend, 'set_friend_add_request', { flag: 'mock-friend-1', approve: true, remark: '新朋友' }), null);
  const notice = last(events);
  assert.equal(events.length, beforeApprove + 1);
  assert.equal(notice.post_type, 'notice');
  assert.equal(notice.notice_type, 'friend_add');
  assert.equal(notice.user_id, 40001);
  assert.equal(notice.self_id, 10001);

  const added = (await call<any[]>(backend, 'get_friend_list', {})).find(friend => friend.user_id === 40001);
  assert.ok(added);
  assert.equal(added.nickname, '新朋友');
  assert.equal(added.remark, '新朋友');
  assert.deepEqual(await call<any[]>(backend, 'get_friend_add_request', { flag: 'mock-friend-1' }), []);
  // 再次处理同一个 flag → 1404。
  await assert.rejects(() => call(backend, 'set_friend_add_request', { flag: 'mock-friend-1', approve: true }), hasRetcode(1404));

  // 拒绝：从待处理中移除，不发 notice，也不会成为好友。
  const second = await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40002, comment: '拒绝我' });
  assert.equal((second as any).flag, 'mock-friend-2');
  const beforeReject = events.length;
  assert.equal(await call(backend, 'set_friend_add_request', { flag: 'mock-friend-2', approve: false }), null);
  assert.equal(events.length, beforeReject);
  assert.deepEqual(await call<any[]>(backend, 'get_friend_add_request', { user_id: 40002 }), []);
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).some(friend => friend.user_id === 40002), false);

  // 自定义 flag、重复 flag、缺省 remark（昵称回退 mock-user-<id>）与参数校验。
  const custom = await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40003, flag: 'custom-friend' });
  assert.equal((custom as any).flag, 'custom-friend');
  await assert.rejects(
    () => backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40004, flag: 'custom-friend' }),
    hasRetcode(100, /flag/),
  );
  await call(backend, 'set_friend_add_request', { flag: 'custom-friend', approve: true });
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).find(friend => friend.user_id === 40003)?.nickname, 'mock-user-40003');
  await assert.rejects(() => backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 'abc' } as never), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_friend_add_request', { flag: 'nope', approve: true }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_friend_add_request', { approve: true }), hasRetcode(100));

  // approve 缺省视为 true（NapCat 语义：只有显式 false 才拒绝）；非法 approve 不消耗请求。
  const defaulted = await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40005, comment: '默认同意' });
  assert.equal((defaulted as any).flag, 'mock-friend-3');
  await assert.rejects(() => call(backend, 'set_friend_add_request', { flag: 'mock-friend-3', approve: 'maybe' }), hasRetcode(100));
  assert.equal((await call<any[]>(backend, 'get_friend_add_request', { flag: 'mock-friend-3' })).length, 1);
  const beforeDefaultApprove = events.length;
  assert.equal(await call(backend, 'set_friend_add_request', { flag: 'mock-friend-3' }), null);
  assert.equal(events.length, beforeDefaultApprove + 1);
  assert.equal(last(events).notice_type, 'friend_add');
  assert.equal(last(events).user_id, 40005);
  const defaultFriend = (await call<any[]>(backend, 'get_friend_list', {})).find(friend => friend.user_id === 40005);
  assert.ok(defaultFriend);
  assert.equal(defaultFriend.nickname, 'mock-user-40005');
  assert.equal(defaultFriend.remark, '');
  // 显式字符串 'false' 视为拒绝；remark 不会生效。
  const strFalse = await backend.simulate({ post_type: 'request', request_type: 'friend', user_id: 40006 });
  assert.equal((strFalse as any).flag, 'mock-friend-4');
  const beforeStrFalse = events.length;
  await call(backend, 'set_friend_add_request', { flag: 'mock-friend-4', approve: 'false', remark: '不应生效' });
  assert.equal(events.length, beforeStrFalse);
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).some(friend => friend.user_id === 40006), false);
});

test('加群与邀请请求：同意入群并按类型发 group_increase，拒绝静默移除', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const addReq = await backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 30001, user_id: 40010, comment: '申请入群' });
  assert.equal((addReq as any).flag, 'mock-group-1');
  assert.equal((addReq as any).sub_type, 'add');
  assert.equal((addReq as any).group_id, 30001);
  assert.equal((addReq as any).user_id, 40010);
  assert.equal((addReq as any).comment, '申请入群');
  assert.equal((addReq as any).request_type, 'group');

  const inviteReq = await backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'invite', group_id: 30001, user_id: 40011, comment: '邀请入群', flag: 'invite-flag' });
  assert.equal((inviteReq as any).flag, 'invite-flag');
  assert.equal((inviteReq as any).sub_type, 'invite');

  const all = await call<any[]>(backend, 'get_group_add_request', {});
  assert.deepEqual(all.map(item => item.flag), ['mock-group-1', 'invite-flag']);
  assert.deepEqual(all.map(item => item.sub_type), ['add', 'invite']);
  assert.equal(all[0].group_id, 30001);
  assert.equal(all[0].comment, '申请入群');
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { sub_type: 'invite' })).length, 1);
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { group_id: 30002 })).length, 0);
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { user_id: 40010 }))[0]?.flag, 'mock-group-1');
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { flag: 'invite-flag' }))[0]?.user_id, 40011);
  await assert.rejects(() => call(backend, 'get_group_add_request', { sub_type: 'bogus' }), hasRetcode(100));

  // sub_type 与待处理请求不一致 → 100，请求仍在。
  await assert.rejects(
    () => call(backend, 'set_group_add_request', { flag: 'mock-group-1', sub_type: 'invite', approve: true }),
    hasRetcode(100),
  );
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { flag: 'mock-group-1' })).length, 1);

  // 同意加群：成员入群 + group_increase(approve, operator SELF)。
  const beforeApprove = events.length;
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-1', sub_type: 'add', approve: true }), null);
  const increase = last(events);
  assert.equal(events.length, beforeApprove + 1);
  assert.equal(increase.post_type, 'notice');
  assert.equal(increase.notice_type, 'group_increase');
  assert.equal(increase.sub_type, 'approve');
  assert.equal(increase.group_id, 30001);
  assert.equal(increase.user_id, 40010);
  assert.equal(increase.operator_id, 10001);
  assert.equal(increase.self_id, 10001);
  const members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  const added = members.find(member => member.user_id === 40010);
  assert.ok(added);
  assert.equal(added.nickname, 'mock-user-40010');
  assert.equal(added.role, 'member');

  // 同意邀请（省略 sub_type 时按请求自身类型）：group_increase(invite)。
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'invite-flag', approve: true }), null);
  const inviteIncrease = last(events);
  assert.equal(inviteIncrease.notice_type, 'group_increase');
  assert.equal(inviteIncrease.sub_type, 'invite');
  assert.equal(inviteIncrease.operator_id, 10001);
  assert.equal(inviteIncrease.user_id, 40011);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 })).some(member => member.user_id === 40011), true);

  // 拒绝：静默移除，不产生通知也不入群。
  const rejectReq = await backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 30001, user_id: 40012, comment: '不要我' });
  assert.equal((rejectReq as any).flag, 'mock-group-2');
  const beforeReject = events.length;
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-2', sub_type: 'add', approve: false, reason: '满员' }), null);
  assert.equal(events.length, beforeReject);
  assert.deepEqual(await call<any[]>(backend, 'get_group_add_request', { user_id: 40012 }), []);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 })).some(member => member.user_id === 40012), false);

  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-2', sub_type: 'add', approve: true }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'missing', sub_type: 'add', approve: true }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_group_add_request', { sub_type: 'add', approve: true }), hasRetcode(100));
  await assert.rejects(
    () => backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 404, user_id: 1 }),
    hasRetcode(1404),
  );
  await assert.rejects(
    () => backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'other', group_id: 30001, user_id: 1 } as never),
    hasRetcode(100),
  );

  // approve 缺省视为 true；非法 approve 不消耗请求；reason 仅接受并忽略。
  const defaulted = await backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 30002, user_id: 40013, comment: '默认同意' });
  assert.equal((defaulted as any).flag, 'mock-group-3');
  await assert.rejects(() => call(backend, 'set_group_add_request', { flag: 'mock-group-3', sub_type: 'add', approve: 'maybe' }), hasRetcode(100));
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { flag: 'mock-group-3' })).length, 1);
  const beforeDefaultApprove = events.length;
  assert.equal(await call(backend, 'set_group_add_request', { flag: 'mock-group-3' }), null);
  assert.equal(events.length, beforeDefaultApprove + 1);
  assert.equal(last(events).notice_type, 'group_increase');
  assert.equal(last(events).sub_type, 'approve');
  assert.equal(last(events).group_id, 30002);
  assert.equal(last(events).user_id, 40013);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30002 })).some(member => member.user_id === 40013), true);
  // 邀请请求显式 approve: 'false' 视为拒绝（静默移除，不入群不发通知）。
  const inviteReject = await backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'invite', group_id: 30002, user_id: 40014 });
  assert.equal((inviteReject as any).flag, 'mock-group-4');
  const beforeInviteReject = events.length;
  await call(backend, 'set_group_add_request', { flag: 'mock-group-4', sub_type: 'invite', approve: 'false', reason: '不欢迎' });
  assert.equal(events.length, beforeInviteReject);
  assert.equal((await call<any[]>(backend, 'get_group_add_request', { flag: 'mock-group-4' })).length, 0);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30002 })).some(member => member.user_id === 40014), false);
});

test('合并转发：发送内联/原始/引用节点，按转发 id 或消息 id 读取', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const sent = await call<{ message_id: number }>(backend, 'send_private_forward_msg', {
    user_id: 20001,
    messages: [
      { type: 'node', data: { user_id: 20001, nickname: '小梦', content: '第一句' } },
      { type: 'node', data: { user_id: 20002, nickname: '阿岚', content: [{ type: 'text', data: { text: '第二句' } }, { type: 'face', data: { id: '1' } }] } },
      { sender: { user_id: 20003, nickname: '夜航船' }, time: 1700000000, message: [{ type: 'text', data: { text: '原始节点' } }] },
    ],
  });
  assert.equal(typeof sent.message_id, 'number');
  const sentEvent = last(events);
  assert.equal(sentEvent.post_type, 'message_sent');
  assert.equal(sentEvent.message_type, 'private');
  assert.equal(sentEvent.target_id, 20001);
  assert.equal(sentEvent.message.length, 1);
  assert.equal(sentEvent.message[0].type, 'forward');
  const forwardId = sentEvent.message[0].data.id as string;
  assert.equal(forwardId, 'mock-forward-1');

  // 存下来的消息体是 forward 段，get_msg 可读回；带 target_id 保持会话归属一致。
  const stored = await call<any>(backend, 'get_msg', { message_id: sent.message_id });
  assert.equal(stored.message[0].type, 'forward');
  assert.equal(stored.message[0].data.id, 'mock-forward-1');
  assert.equal(stored.target_id, 20001);
  assert.equal(stored.user_id, 10001);

  // 按转发 id 读取：节点形状 { sender, time, message, raw_message, message_id }。
  const byId = await call<{ messages: any[] }>(backend, 'get_forward_msg', { id: forwardId });
  assert.equal(byId.messages.length, 3);
  assert.deepEqual(byId.messages[0].sender, { user_id: 20001, nickname: '小梦' });
  assert.deepEqual(byId.messages[0].message, [{ type: 'text', data: { text: '第一句' } }]);
  assert.equal(byId.messages[0].raw_message, '第一句');
  assert.equal(typeof byId.messages[0].message_id, 'number');
  assert.equal(typeof byId.messages[0].time, 'number');
  assert.equal(byId.messages[1].message.map((segment: any) => segment.type).join(','), 'text,face');
  assert.deepEqual(byId.messages[2].sender, { user_id: 20003, nickname: '夜航船' });
  assert.equal(byId.messages[2].time, 1700000000);
  assert.equal(byId.messages[2].raw_message, '原始节点');
  assert.equal(byId.messages[2].message_id, 1000000002);
  // 返回的是副本：修改结果不影响已存缓存。
  byId.messages[0].sender.nickname = '被外部改了';
  byId.messages[0].message[0].data.text = '被外部改了';
  const again = await call<{ messages: any[] }>(backend, 'get_forward_msg', { id: forwardId });
  assert.equal(again.messages[0].sender.nickname, '小梦');
  assert.equal(again.messages[0].message[0].data.text, '第一句');

  // 通过 message_id 读同一条合并转发。
  const byMessageId = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: sent.message_id });
  assert.deepEqual(byMessageId.messages, again.messages);
  // 也可以直接按节点引用（mock-node-N 或合成 message_id）读取单条节点。
  const nodeByRef = await call<{ messages: any[] }>(backend, 'get_forward_msg', { id: 'mock-node-1' });
  assert.equal(nodeByRef.messages.length, 1);
  assert.equal(nodeByRef.messages[0].message[0].data.text, '第一句');
  const nodeByMessageId = await call<{ messages: any[] }>(backend, 'get_forward_msg', { id: again.messages[0].message_id });
  assert.equal(nodeByMessageId.messages.length, 1);
  assert.equal(nodeByMessageId.messages[0].sender.user_id, 20001);

  // 群合并转发。
  const groupSent = await call<{ message_id: number }>(backend, 'send_group_forward_msg', {
    group_id: 30001,
    messages: [{ type: 'node', data: { user_id: 20001, nickname: '小梦', content: '群里转发' } }],
  });
  const groupEvent = last(events);
  assert.equal(groupEvent.post_type, 'message_sent');
  assert.equal(groupEvent.group_id, 30001);
  assert.equal(groupEvent.message[0].data.id, 'mock-forward-2');
  const groupForward = await call<{ messages: any[] }>(backend, 'get_forward_msg', { id: 'mock-forward-2' });
  assert.equal(groupForward.messages.length, 1);
  assert.equal(groupForward.messages[0].message[0].data.text, '群里转发');
  const groupStored = await call<any>(backend, 'get_msg', { message_id: groupSent.message_id });
  assert.equal(groupStored.group_id, 30001);
  const groupByMsg = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: groupSent.message_id });
  assert.equal(groupByMsg.messages[0].message[0].data.text, '群里转发');

  // 引用：转发 id 展开为多条；节点 message_id 引用为单条。
  const refSent = await call<{ message_id: number }>(backend, 'send_private_forward_msg', {
    user_id: 20002,
    messages: [
      { type: 'node', data: { id: forwardId } },
      { type: 'node', data: { id: again.messages[0].message_id } },
    ],
  });
  const refForward = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: refSent.message_id });
  assert.equal(refForward.messages.length, 4);
  assert.deepEqual(refForward.messages.map(node => node.sender.nickname), ['小梦', '阿岚', '夜航船', '小梦']);

  // 引用 mock-node-1（第一个被创建的节点引用）。
  const nodeRefSent = await call<{ message_id: number }>(backend, 'send_private_forward_msg', {
    user_id: 20001,
    messages: [{ type: 'node', data: { id: 'mock-node-1' } }],
  });
  const nodeRef = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: nodeRefSent.message_id });
  assert.equal(nodeRef.messages.length, 1);
  assert.equal(nodeRef.messages[0].sender.user_id, 20001);
  assert.equal(nodeRef.messages[0].message[0].data.text, '第一句');

  // 缺省用户/昵称与时间由后端补全。
  const minimal = await call<{ message_id: number }>(backend, 'send_private_forward_msg', {
    user_id: 20001,
    messages: [{ type: 'node', data: { content: '无署名节点' } }],
  });
  const minimalForward = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: minimal.message_id });
  assert.equal(minimalForward.messages[0].sender.user_id, 10001);
  assert.equal(minimalForward.messages[0].sender.nickname, '影梦');
  assert.ok(minimalForward.messages[0].time > 1700000000);

  await assert.rejects(() => call(backend, 'get_forward_msg', { id: 'mock-forward-404' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_forward_msg', { message_id: 999999 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_forward_msg', {}), hasRetcode(100));
  // 不含 forward 段的消息。
  const plain = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '普通消息' });
  await assert.rejects(() => call(backend, 'get_forward_msg', { message_id: plain.message_id }), hasRetcode(1404));
  // 参数校验。
  await assert.rejects(() => call(backend, 'send_private_forward_msg', { user_id: 20001, messages: [] }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'send_private_forward_msg', { user_id: 20001, messages: 'x' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'send_private_forward_msg', { user_id: 20001, messages: [null] }), hasRetcode(100));
  await assert.rejects(
    () => call(backend, 'send_private_forward_msg', { user_id: 20001, messages: [{ type: 'node', data: { id: 'mock-forward-404' } }] }),
    hasRetcode(1404),
  );
  await assert.rejects(
    () => call(backend, 'send_group_forward_msg', { group_id: 404, messages: [{ type: 'node', data: { content: 'x' } }] }),
    hasRetcode(1404),
  );
  await assert.rejects(() => call(backend, 'send_group_forward_msg', { group_id: 30001, messages: [{ type: 'node', data: {} }] }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'send_group_forward_msg', { group_id: 30001, messages: [{ type: 'node', data: { content: [] } }] }), hasRetcode(100));
});

test('get_image / get_record：索引消息中的图片与语音段并按 NapCat 形状返回', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const sent = await call<{ message_id: number }>(backend, 'send_group_msg', {
    group_id: 30001,
    message: [
      { type: 'image', data: { file: 'cat.png', url: 'https://cdn.example.com/cat.png', file_size: 2048 } },
      { type: 'record', data: { file: 'hello.amr', url: 'https://cdn.example.com/hello.amr' } },
    ],
  });
  assert.equal(typeof sent.message_id, 'number');

  // 图片：file / url 均可命中索引，返回 { file, url, file_size }（file_size 按 OneBot 为字符串）。
  for (const key of ['cat.png', 'https://cdn.example.com/cat.png']) {
    const image = await call<any>(backend, 'get_image', { file: key });
    assert.deepEqual(image, {
      file: 'cat.png',
      url: 'https://cdn.example.com/cat.png',
      file_size: '2048',
    });
  }

  // 语音：out_format 缺省 mp3；file/url 为 <源>.<格式>，base64 解码为 mock 标记。
  const record = await call<any>(backend, 'get_record', { file: 'hello.amr' });
  assert.deepEqual(record, {
    file: 'hello.amr.mp3',
    url: 'hello.amr.mp3',
    base64: Buffer.from('mock-record:hello.amr#mp3', 'utf8').toString('base64'),
  });
  const wav = await call<any>(backend, 'get_record', { file: 'https://cdn.example.com/hello.amr', out_format: 'wav' });
  assert.equal(wav.file, 'hello.amr.wav');
  assert.equal(wav.url, 'hello.amr.wav');
  assert.equal(Buffer.from(wav.base64, 'base64').toString('utf8'), 'mock-record:hello.amr#wav');
  for (const format of ['mp3', 'wav', 'amr', 'silk', 'ogg', 'wma', 'm4a', 'spx', 'flac']) {
    const converted = await call<any>(backend, 'get_record', { file: 'hello.amr', out_format: format });
    assert.equal(converted.file, `hello.amr.${format}`);
    assert.equal(Buffer.from(converted.base64, 'base64').toString('utf8'), `mock-record:hello.amr#${format}`);
  }

  // 未被索引、但已是 http(s) URL 或存在的绝对文件路径 → 回显。
  const remoteImage = await call<any>(backend, 'get_image', { file: 'https://cdn.example.com/unknown.png' });
  assert.deepEqual(remoteImage, { file: 'https://cdn.example.com/unknown.png', url: 'https://cdn.example.com/unknown.png' });
  const existingFile = fileURLToPath(import.meta.url);
  const localImage = await call<any>(backend, 'get_image', { file: existingFile });
  assert.deepEqual(localImage, { file: existingFile });
  const remoteRecord = await call<any>(backend, 'get_record', { file: 'https://cdn.example.com/fresh.mp3', out_format: 'ogg' });
  assert.equal(remoteRecord.file, 'https://cdn.example.com/fresh.mp3.ogg');
  assert.equal(remoteRecord.url, 'https://cdn.example.com/fresh.mp3.ogg');
  assert.equal(Buffer.from(remoteRecord.base64, 'base64').toString('utf8'), 'mock-record:https://cdn.example.com/fresh.mp3#ogg');
  const localRecord = await call<any>(backend, 'get_record', { file: existingFile });
  assert.equal(localRecord.file, `${existingFile}.mp3`);

  // 未知引用 → 1404；类型不匹配（语音 key 当图片 / 图片 key 当语音）→ 1404。
  await assert.rejects(() => call(backend, 'get_image', { file: 'nope.png' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_image', { file: 'hello.amr' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_record', { file: 'cat.png' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_record', { file: 'nope.amr' }), hasRetcode(1404));
  // 缺少 file / 非法格式 → 100。
  await assert.rejects(() => call(backend, 'get_image', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_record', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_record', { file: 'hello.amr', out_format: 'exe' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_record', { file: 'hello.amr', out_format: 123 }), hasRetcode(100));
  // 以上读操作不应产生任何额外通知。
  assert.equal(events.some(event => event.post_type === 'notice'), false);

  // 模拟群消息里的图片/语音同样进入索引；缺省 file 的图片段不会被索引。
  await backend.simulate({
    message_type: 'group',
    group_id: 30001,
    user_id: 20001,
    message: [
      { type: 'record', data: { file: 'reply.silk' } },
      { type: 'image', data: { file: 'sim.png', url: 'https://cdn.example.com/sim.png' } },
    ],
  });
  assert.equal((await call<any>(backend, 'get_image', { file: 'https://cdn.example.com/sim.png' })).file, 'sim.png');
  assert.equal((await call<any>(backend, 'get_record', { file: 'reply.silk', out_format: 'amr' })).file, 'reply.silk.amr');

  // 合并转发节点里的图片同样进入索引。
  await call(backend, 'send_private_forward_msg', {
    user_id: 20001,
    messages: [{ type: 'node', data: { user_id: 20001, nickname: '小梦', content: [{ type: 'image', data: { file: 'inside.png', url: 'https://cdn.example.com/inside.png' } }] } }],
  });
  const nested = await call<any>(backend, 'get_image', { file: 'inside.png' });
  assert.deepEqual(nested, { file: 'inside.png', url: 'https://cdn.example.com/inside.png' });

  // 清理缓存后索引与原始消息一并清除。
  await call(backend, 'clean_cache', {});
  await assert.rejects(() => call(backend, 'get_image', { file: 'cat.png' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_record', { file: 'hello.amr' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_msg', { message_id: sent.message_id }), hasRetcode(1404));
});

test('clean_cache：清除消息/转发/索引/表情回应与荣誉计数，保留好友、群、成员、群文件与单调 ID', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const first = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '清理前' });
  const forward = await call<{ message_id: number }>(backend, 'send_group_forward_msg', {
    group_id: 30001,
    messages: [{ type: 'node', data: { user_id: 20001, nickname: '小梦', content: '转发内容' } }],
  });
  const forwardId = last(events).message[0].data.id as string;
  await call(backend, 'set_msg_emoji_like', { message_id: first.message_id, emoji_id: '76' });
  await call(backend, 'upload_group_file', { group_id: 30001, file: '/tmp/mock-clean.bin', name: '保留.bin', file_size: 9 });
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20001, message: '模拟发言' });
  const honorBefore = await call<any>(backend, 'get_group_honor_info', { group_id: 30001 });
  assert.equal(honorBefore.talkative_list.length, 2);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: first.message_id }), [{ emoji_id: '76', count: 1 }]);

  assert.equal(await call(backend, 'clean_cache', {}), null);

  await assert.rejects(() => call(backend, 'get_msg', { message_id: first.message_id }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_msg', { message_id: forward.message_id }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_forward_msg', { id: forwardId }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_forward_msg', { message_id: forward.message_id }), hasRetcode(1404));
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: first.message_id }), []);
  const honorAfter = await call<any>(backend, 'get_group_honor_info', { group_id: 30001 });
  assert.deepEqual(honorAfter.talkative_list, []);
  assert.equal(honorAfter.current_talkative, undefined);
  assert.deepEqual(await call<any[]>(backend, 'get_friend_msg_history', { user_id: 20001 }), { messages: [] } as never);
  assert.deepEqual((await call<any>(backend, 'get_group_msg_history', { group_id: 30001 })).messages, []);

  // 好友 / 群 / 成员 / 群文件保留。
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).length, 3);
  assert.equal((await call<any[]>(backend, 'get_group_list', {})).length, 2);
  const members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.equal(members.length, 5);
  const files = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.equal(files.files.length, 1);
  assert.equal(files.files[0].file_name, '保留.bin');
  assert.equal((await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 })).used_space, 9);

  // 消息 / 转发 id 仍然单调递增，新转发可正常读取。
  const next = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '清理后' });
  assert.ok(next.message_id > forward.message_id && next.message_id > first.message_id);
  const nextForward = await call<{ message_id: number }>(backend, 'send_group_forward_msg', {
    group_id: 30001,
    messages: [{ type: 'node', data: { content: '新转发' } }],
  });
  const nextForwardId = last(events).message[0].data.id as string;
  assert.notEqual(nextForwardId, forwardId);
  const nextForwardData = await call<{ messages: any[] }>(backend, 'get_forward_msg', { message_id: nextForward.message_id });
  assert.equal(nextForwardData.messages[0].message[0].data.text, '新转发');
  // 老节点引用在清理后失效。
  await assert.rejects(
    () => call(backend, 'send_private_forward_msg', { user_id: 20001, messages: [{ type: 'node', data: { id: 'mock-node-1' } }] }),
    hasRetcode(1404),
  );
});

test('群文件：上传通知、根目录/文件夹列表、系统信息、下载地址与删除', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const emptyInfo = await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 });
  assert.deepEqual(emptyInfo, { file_count: 0, limit_count: 10000, used_space: 0, total_space: 10 * 1024 * 1024 * 1024 });
  assert.deepEqual(await call<any>(backend, 'get_group_root_files', { group_id: 30001 }), { files: [], folders: [] });
  assert.deepEqual(await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'folder-a' }), { files: [], folders: [] });
  await assert.rejects(() => call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-404' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-404' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_root_files', { group_id: 404 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_file_system_info', { group_id: 404 }), hasRetcode(1404));

  // 本地真实文件：未传 file_size 时从 fs.statSync 取大小。
  const realFile = fileURLToPath(import.meta.url);
  const realSize = fs.statSync(realFile).size;
  assert.equal(await call(backend, 'upload_group_file', { group_id: 30001, file: realFile, name: '设计稿.pdf' }), null);
  const uploadNotice = last(events);
  assert.equal(uploadNotice.post_type, 'notice');
  assert.equal(uploadNotice.notice_type, 'group_upload');
  assert.equal(uploadNotice.group_id, 30001);
  assert.equal(uploadNotice.user_id, 10001);
  assert.deepEqual(uploadNotice.file, { id: 'mock-file-1', name: '设计稿.pdf', size: realSize, busid: 102 });
  assert.deepEqual(Object.keys(uploadNotice.file).sort(), ['busid', 'id', 'name', 'size']);

  // 显式大小 + 文件夹（自动建文件夹），也接受 size 别名。
  assert.equal(await call(backend, 'upload_group_file', { group_id: 30001, file: 'mock://draft', name: '二稿.sketch', file_size: 1234, folder: 'folder-a' }), null);
  assert.equal(last(events).file.id, 'mock-file-2');
  assert.equal(last(events).file.size, 1234);
  assert.equal(await call(backend, 'upload_group_file', { group_id: 30001, file: 'mock://note', name: '笔记.txt', size: '88' }), null);
  assert.equal(last(events).file.id, 'mock-file-3');
  assert.equal(last(events).file.size, 88);

  const root = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.deepEqual(root.files.map((file: any) => file.file_id), ['mock-file-1', 'mock-file-3']);
  assert.equal(root.folders.length, 1);
  assert.equal(root.folders[0].folder_id, 'folder-a');
  assert.equal(root.folders[0].folder_name, 'folder-a');
  assert.equal(root.folders[0].total_file_count, 1);
  assert.equal(root.folders[0].creator, 10001);
  assert.equal(root.folders[0].creator_name, '影梦');
  assert.equal(typeof root.folders[0].create_time, 'number');
  assert.equal(root.files[0].file_name, '设计稿.pdf');
  assert.equal(root.files[0].busid, 102);
  assert.equal(root.files[0].uploader, 10001);
  assert.equal(root.files[0].uploader_name, '影梦');
  assert.equal(root.files[0].file_size, realSize);
  assert.equal(root.files[0].download_times, 0);
  assert.ok(root.files[0].dead_time > root.files[0].upload_time);
  assert.equal(root.files[0].modify_time, root.files[0].upload_time);
  assert.deepEqual(Object.keys(root.files[0]).sort(), [
    'busid', 'dead_time', 'download_times', 'file_id', 'file_name', 'file_size',
    'modify_time', 'upload_time', 'uploader', 'uploader_name',
  ]);

  const folded = await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'folder-a' });
  assert.deepEqual(folded.files.map((file: any) => file.file_name), ['二稿.sketch']);
  assert.deepEqual(folded.folders, []);
  // 省略 folder_id（或传根目录 '/'）返回根目录内容。
  assert.deepEqual((await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001 })).files.map((file: any) => file.file_id), ['mock-file-1', 'mock-file-3']);
  assert.deepEqual((await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: '/' })).files.map((file: any) => file.file_id), ['mock-file-1', 'mock-file-3']);

  const info = await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 });
  assert.equal(info.file_count, 3);
  assert.equal(info.used_space, realSize + 1234 + 88);
  assert.equal(info.limit_count, 10000);
  assert.equal(info.total_space, 10 * 1024 * 1024 * 1024);

  assert.deepEqual(await call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-1' }), { url: 'mock://group-file/mock-file-1' });
  assert.deepEqual(await call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-2' }), { url: 'mock://group-file/mock-file-2' });
  assert.equal(await call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-1' }), null);
  const rootAfter = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.deepEqual(rootAfter.files.map((file: any) => file.file_id), ['mock-file-3']);
  assert.equal((await call<any>(backend, 'get_group_file_system_info', { group_id: 30001 })).file_count, 2);
  await assert.rejects(() => call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-1' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_file_url', { group_id: 30001, file_id: 'mock-file-1' }), hasRetcode(1404));

  // 删除文件夹内的文件后文件夹计数归零（文件夹本身保留）。
  assert.equal(await call(backend, 'delete_group_file', { group_id: 30001, file_id: 'mock-file-2' }), null);
  const rootFinal = await call<any>(backend, 'get_group_root_files', { group_id: 30001 });
  assert.equal(rootFinal.folders.length, 1);
  assert.equal(rootFinal.folders[0].total_file_count, 0);
  assert.deepEqual((await call<any>(backend, 'get_group_files_by_folder', { group_id: 30001, folder_id: 'folder-a' })).files, []);

  // 校验：空 file/name → 100；未知群 → 1404；file_id 缺失 → 100。
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 30001, file: '', name: 'x' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 30001, file: 'x', name: '  ' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'upload_group_file', { group_id: 404, file: 'x', name: 'x' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'delete_group_file', { group_id: 30001 }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_group_file_url', { group_id: 30001, file_id: '' }), hasRetcode(100));
});

test('群荣誉：按累计发言数生成 current_talkative 与 talkative_list，支持 type 过滤', async () => {
  const backend = new MockBackend();

  const empty = await call<any>(backend, 'get_group_honor_info', { group_id: 30002 });
  assert.equal(empty.group_id, 30002);
  assert.deepEqual(empty.talkative_list, []);
  assert.equal(empty.current_talkative, undefined);
  assert.deepEqual(empty.performer_list, []);
  assert.deepEqual(empty.legend_list, []);
  assert.deepEqual(empty.emotion_list, []);

  for (let i = 0; i < 3; i += 1) {
    await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20001, message: `小梦 ${i}` });
  }
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20002, message: '阿岚 1' });
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20003, message: '夜航船 1' });
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20003, message: '夜航船 2' });
  await call(backend, 'send_group_msg', { group_id: 30001, message: '机器人自己说一句' });
  // 其它群的消息不串台。
  await backend.simulate({ message_type: 'group', group_id: 30002, user_id: 20002, message: '别的群' });

  const honor = await call<any>(backend, 'get_group_honor_info', { group_id: 30001 });
  assert.equal(honor.group_id, 30001);
  assert.deepEqual(honor.talkative_list.map((item: any) => item.user_id), [20001, 20003, 10001, 20002]);
  assert.deepEqual(honor.talkative_list.map((item: any) => item.description), ['今日发言 3 条', '今日发言 2 条', '今日发言 1 条', '今日发言 1 条']);
  assert.equal(honor.talkative_list[0].nickname, '小梦');
  assert.equal(honor.talkative_list[0].avatar, '');
  assert.deepEqual(honor.current_talkative, { user_id: 20001, nickname: '小梦', avatar: '', day_count: 1 });
  assert.deepEqual(honor.performer_list, []);
  assert.deepEqual(honor.legend_list, []);
  assert.deepEqual(honor.emotion_list, []);

  const onlyTalkative = await call<any>(backend, 'get_group_honor_info', { group_id: 30001, type: 'talkative' });
  assert.equal(onlyTalkative.talkative_list.length, 4);
  assert.equal(onlyTalkative.current_talkative.user_id, 20001);
  const onlyPerformer = await call<any>(backend, 'get_group_honor_info', { group_id: 30001, type: 'performer' });
  assert.deepEqual(onlyPerformer.talkative_list, []);
  assert.equal(onlyPerformer.current_talkative, undefined);
  assert.deepEqual(onlyPerformer.performer_list, []);
  assert.equal((await call<any>(backend, 'get_group_honor_info', { group_id: 30001, type: 'all' })).talkative_list.length, 4);

  // 成员被踢后不再出现在榜单；机器人自己退群后其计数也不再计入。
  await call(backend, 'set_group_kick', { group_id: 30001, user_id: 20002 });
  const afterKick = await call<any>(backend, 'get_group_honor_info', { group_id: 30001 });
  assert.equal(afterKick.talkative_list.some((item: any) => item.user_id === 20002), false);
  assert.equal(afterKick.talkative_list.length, 3);
  await call(backend, 'set_group_leave', { group_id: 30001 });
  const afterLeave = await call<any>(backend, 'get_group_honor_info', { group_id: 30001, type: 'all' });
  assert.deepEqual(afterLeave.talkative_list.map((item: any) => item.user_id), [20001, 20003]);

  await assert.rejects(() => call(backend, 'get_group_honor_info', { group_id: 30001, type: 'unknown' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_group_honor_info', { group_id: 404 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_honor_info', {}), hasRetcode(100));
});

test('表情回应：set_msg_emoji_like 开关语义、通知与 get_emoji_likes', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const groupMsg = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '给个表情' });
  const noticeStart = events.length;
  assert.equal(await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: 76 }), null);
  assert.equal(events.length, noticeStart + 1);
  const notice = last(events);
  assert.equal(notice.post_type, 'notice');
  assert.equal(notice.notice_type, 'group_msg_emoji_like');
  assert.equal(notice.self_id, 10001);
  assert.equal(notice.group_id, 30001);
  assert.equal(notice.user_id, 10001);
  assert.equal(notice.message_id, groupMsg.message_id);
  assert.deepEqual(notice.likes, [{ emoji_id: '76', count: 1 }]);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id }), [{ emoji_id: '76', count: 1 }]);

  // 第二个表情：通知里的 likes 为最新全量列表。
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '128' });
  assert.equal(events.length, noticeStart + 2);
  assert.deepEqual(last(events).likes, [{ emoji_id: '76', count: 1 }, { emoji_id: '128', count: 1 }]);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id }), [{ emoji_id: '76', count: 1 }, { emoji_id: '128', count: 1 }]);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id, emoji_id: 128 }), [{ emoji_id: '128', count: 1 }]);

  // 重复 set:true 幂等：不再发通知，计数不变。
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '76', set: true });
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: 76, set: 'true' });
  assert.equal(events.length, noticeStart + 2);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id }), [{ emoji_id: '76', count: 1 }, { emoji_id: '128', count: 1 }]);

  // 取消：计数更新，不发通知；字符串 'false' 同样解析为取消。
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '76', set: false });
  assert.equal(events.length, noticeStart + 2);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id }), [{ emoji_id: '128', count: 1 }]);
  // 再次取消不存在的回应：静默空操作。
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '76', set: 'false' });
  assert.equal(events.length, noticeStart + 2);
  // 取消最后一个回应后列表为空；重新 set:true 会再次触发通知。
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '128', set: false });
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: groupMsg.message_id }), []);
  await call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: 128 });
  assert.equal(events.length, noticeStart + 3);
  assert.deepEqual(last(events).likes, [{ emoji_id: '128', count: 1 }]);

  // 私聊消息：可设置/查询，但不发群通知。
  const privateMsg = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '私聊表情' });
  const privateStart = events.length;
  await call(backend, 'set_msg_emoji_like', { message_id: privateMsg.message_id, emoji_id: '76' });
  assert.equal(events.length, privateStart);
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: privateMsg.message_id }), [{ emoji_id: '76', count: 1 }]);

  // 模拟入站的群消息也能被回应并触发通知。
  const simulated = await backend.simulate({ message_type: 'group', group_id: 30002, user_id: 20002, message: '别的群的表情' });
  const simulatedId = (simulated as { message_id: number }).message_id;
  await call(backend, 'set_msg_emoji_like', { message_id: simulatedId, emoji_id: '99' });
  assert.equal(last(events).group_id, 30002);
  assert.equal(last(events).notice_type, 'group_msg_emoji_like');

  // 未知消息可查询为空数组，设置则 1404；参数校验。
  assert.deepEqual(await call<any[]>(backend, 'get_emoji_likes', { message_id: 99999 }), []);
  await assert.rejects(() => call(backend, 'set_msg_emoji_like', { message_id: 99999, emoji_id: '76' }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '   ' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id, emoji_id: '76', set: 'maybe' }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'set_msg_emoji_like', { message_id: groupMsg.message_id }), hasRetcode(100));
  await assert.rejects(() => call(backend, 'get_emoji_likes', {}), hasRetcode(100));
});

test('send_like：校验用户存在、times 夹紧到 1..10 并累计收到的赞', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  assert.equal(await call(backend, 'send_like', { user_id: 20001, times: 3 }), null);
  assert.equal(backend.getReceivedLikes(20001), 3);
  assert.equal(events.length, 0);

  // 缺省 times=1；超过 10 夹紧到 10；小于 1 夹紧到 1。
  await call(backend, 'send_like', { user_id: 20001 });
  assert.equal(backend.getReceivedLikes(20001), 4);
  await call(backend, 'send_like', { user_id: 20001, times: 99 });
  assert.equal(backend.getReceivedLikes(20001), 14);
  await call(backend, 'send_like', { user_id: 20001, times: 0 });
  assert.equal(backend.getReceivedLikes(20001), 15);
  await call(backend, 'send_like', { user_id: 20001, times: -5 });
  assert.equal(backend.getReceivedLikes(20001), 16);

  // 仅在群里的成员（非好友）也能收到赞；其他用户不受影响。
  await call(backend, 'send_like', { user_id: 30004, times: 2 });
  assert.equal(backend.getReceivedLikes(30004), 2);
  assert.equal(backend.getReceivedLikes(20002), 0);

  await assert.rejects(() => call(backend, 'send_like', { user_id: 99999 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'send_like', {}), hasRetcode(100));
  await assert.rejects(() => call(backend, 'send_like', { user_id: 'abc' }), hasRetcode(100));
  assert.equal(events.length, 0);
});

test('send_group_msg 接受全部官方消息段类型并原样保存；仅 poke 的消息转为通知', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const segments = [
    { type: 'text', data: { text: '文本' } },
    { type: 'face', data: { id: '178' } },
    { type: 'image', data: { file: 'pic.png', url: 'https://cdn.example.com/pic.png' } },
    { type: 'record', data: { file: 'voice.amr' } },
    { type: 'video', data: { file: 'v.mp4' } },
    { type: 'at', data: { qq: '20001' } },
    { type: 'share', data: { url: 'https://example.com', title: '分享' } },
    { type: 'reply', data: { id: '1' } },
    { type: 'forward', data: { id: 'mock-forward-x' } },
    { type: 'node', data: { user_id: 20001, nickname: '小梦', content: '节点' } },
    { type: 'xml', data: { data: '<msg/>' } },
    { type: 'json', data: { data: '{"a":1}' } },
    { type: 'poke', data: { id: '20002' } },
    { type: 'dice', data: { result: '4' } },
    { type: 'rps', data: { result: '2' } },
    { type: 'markdown', data: { content: '**md**' } },
    { type: 'music', data: { type: 'qq', id: '123' } },
    { type: 'contact', data: { type: 'qq', id: '20003' } },
    { type: 'location', data: { lat: '31.23', lon: '121.47' } },
    { type: 'mface', data: { id: '1' } },
    { type: 'file', data: { file: 'doc.pdf', url: 'https://cdn.example.com/doc.pdf' } },
    { type: 'custom_unknown', data: { foo: 'bar' } },
  ];
  const sent = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: segments });
  const sentEvent = last(events);
  assert.equal(sentEvent.post_type, 'message_sent');
  assert.equal(sentEvent.message.length, segments.length);
  assert.deepEqual(sentEvent.message.map((segment: any) => segment.type), segments.map(segment => segment.type));
  const stored = await call<any>(backend, 'get_msg', { message_id: sent.message_id });
  assert.deepEqual(stored.message, segments);
  // 混合消息里的 poke 只是普通段，不额外发通知。
  assert.equal(events.some(event => event.post_type === 'notice'), false);
  // URL 形式的消息字符串同样可以发送（text + CQ 码）。
  const cq = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '你好[CQ:face,id=1]' });
  const cqStored = await call<any>(backend, 'get_msg', { message_id: cq.message_id });
  assert.deepEqual(cqStored.message.map((segment: any) => segment.type), ['text', 'face']);

  // 仅 poke 的群消息：不存储、不发 message_sent，发 notify/poke(target_id 取 data.id)。
  const beforeGroupPoke = events.length;
  const groupPoke = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: [{ type: 'poke', data: { id: '20002' } }] });
  assert.deepEqual(groupPoke, { message_id: 0 });
  assert.equal(events.length, beforeGroupPoke + 1);
  const gp = last(events);
  assert.equal(gp.post_type, 'notice');
  assert.equal(gp.notice_type, 'notify');
  assert.equal(gp.sub_type, 'poke');
  assert.equal(gp.group_id, 30001);
  assert.equal(gp.user_id, 10001);
  assert.equal(gp.target_id, 20002);
  await assert.rejects(() => call(backend, 'get_msg', { message_id: 0 }), hasRetcode(100));
  // 群 poke 支持 target_id 字段；缺失目标时 target_id 兜底为 0。
  await call(backend, 'send_group_msg', { group_id: 30001, message: [{ type: 'poke', data: { target_id: 20003 } }] });
  assert.equal(last(events).target_id, 20003);
  await call(backend, 'send_group_msg', { group_id: 30001, message: [{ type: 'poke', data: {} }] });
  assert.equal(last(events).target_id, 0);

  // 仅 poke 的私聊：data.qq / data.id 优先，缺省目标为对端用户。
  const beforePrivatePoke = events.length;
  const privatePoke = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20003, message: [{ type: 'poke', data: { qq: 20003 } }] });
  assert.deepEqual(privatePoke, { message_id: 0 });
  assert.equal(events.length, beforePrivatePoke + 1);
  const pp = last(events);
  assert.equal(pp.post_type, 'notice');
  assert.equal(pp.notice_type, 'notify');
  assert.equal(pp.sub_type, 'poke');
  assert.equal(pp.user_id, 10001);
  assert.equal(pp.target_id, 20003);
  assert.equal(pp.group_id, undefined);
  // 无目标数据的私聊 poke：target_id 兜底对端 user_id；多段 poke 各发一条。
  await call(backend, 'send_private_msg', { user_id: 20001, message: [{ type: 'poke', data: {} }, { type: 'poke', data: {} }] });
  const pokes = events.slice(-2);
  assert.equal(pokes.length, 2);
  assert.deepEqual(pokes.map(event => (event as any).target_id), [20001, 20001]);
  // 带 data.id 的私聊 poke 以 data.id 为目标。
  await call(backend, 'send_private_msg', { user_id: 20001, message: [{ type: 'poke', data: { id: 20003 } }] });
  assert.equal(last(events).target_id, 20003);
  // 未知群/未知私聊目标不会因 poke 跳过校验。
  await assert.rejects(() => call(backend, 'send_group_msg', { group_id: 404, message: [{ type: 'poke', data: { id: 1 } }] }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'send_group_msg', { group_id: 30001, message: [] }), hasRetcode(100));
});

test('simulate notice：poke、lucky_king、honor、client_status、offline_file、group_upload', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  const poke = await backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', user_id: 20001, target_id: 10001 });
  assert.equal((poke as any).post_type, 'notice');
  assert.equal((poke as any).self_id, 10001);
  assert.equal(typeof (poke as any).time, 'number');
  assert.equal((poke as any).user_id, 20001);
  assert.equal((poke as any).target_id, 10001);
  assert.equal((poke as any).group_id, undefined);
  const groupPoke = await backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 30001, user_id: 20001, target_id: 20002 });
  assert.equal((groupPoke as any).group_id, 30001);
  assert.equal((groupPoke as any).target_id, 20002);
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 404, user_id: 1, target_id: 2 }), hasRetcode(1404));

  const lucky = await backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'lucky_king', group_id: 30001, user_id: 20001, target_id: 20002 });
  assert.deepEqual(
    { notice_type: (lucky as any).notice_type, sub_type: (lucky as any).sub_type, group_id: (lucky as any).group_id, user_id: (lucky as any).user_id, target_id: (lucky as any).target_id, self_id: (lucky as any).self_id },
    { notice_type: 'notify', sub_type: 'lucky_king', group_id: 30001, user_id: 20001, target_id: 20002, self_id: 10001 },
  );
  const honor = await backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'honor', group_id: 30001, user_id: 20003, honor_type: 'performer' });
  assert.equal((honor as any).honor_type, 'performer');
  assert.equal((honor as any).sub_type, 'honor');
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'honor', group_id: 30001, user_id: 20003, honor_type: 'other' } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'lucky_king', group_id: 30001, user_id: 20003 } as never), hasRetcode(100));

  const status = await backend.simulate({ post_type: 'notice', notice_type: 'client_status', online: true, good: false });
  assert.equal((status as any).online, true);
  assert.equal((status as any).good, false);
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'client_status', online: 'yes', good: true } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'client_status', online: true, good: undefined } as never), hasRetcode(100));

  const offline = await backend.simulate({ post_type: 'notice', notice_type: 'offline_file', user_id: 20001, file: { name: '相册.zip', size: 4096, url: 'https://cdn.example.com/a.zip' } });
  assert.deepEqual((offline as any).file, { name: '相册.zip', size: 4096, url: 'https://cdn.example.com/a.zip' });
  assert.equal((offline as any).user_id, 20001);
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'offline_file', user_id: 20001, file: { name: 'x', size: 1, url: '' } } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'offline_file', user_id: 20001 } as never), hasRetcode(100));

  // group_upload：缺省自动生成文件信息；给出部分字段时保留并补全；只发通知，不改群文件状态。
  const upload = await backend.simulate({ post_type: 'notice', notice_type: 'group_upload', group_id: 30001 });
  assert.equal((upload as any).user_id, 10001);
  assert.deepEqual((upload as any).file, { id: 'mock-upload-1', name: 'mock-upload.bin', size: 0, busid: 102 });
  const upload2 = await backend.simulate({ post_type: 'notice', notice_type: 'group_upload', group_id: 30001, user_id: 20001, file: { name: '资料.txt', size: 5, url: 'https://cdn.example.com/a.txt' } });
  assert.deepEqual((upload2 as any).file, { id: 'mock-upload-2', name: '资料.txt', size: 5, busid: 102, url: 'https://cdn.example.com/a.txt' });
  assert.equal((upload2 as any).user_id, 20001);
  assert.deepEqual(await call<any>(backend, 'get_group_root_files', { group_id: 30001 }), { files: [], folders: [] });
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_upload', group_id: 404 }), hasRetcode(1404));

  assert.deepEqual(events.map(event => `${event.post_type}:${(event as any).notice_type}:${(event as any).sub_type ?? ''}`), [
    'notice:notify:poke',
    'notice:notify:poke',
    'notice:notify:lucky_king',
    'notice:notify:honor',
    'notice:client_status:',
    'notice:offline_file:',
    'notice:group_upload:',
    'notice:group_upload:',
  ]);
});

test('simulate notice：群成员/管理员/禁言/名片/撤回/好友等通知更新状态并返回完整事件', async () => {
  const backend = new MockBackend();
  const events = collect(backend);

  // group_increase：自动补成员（operator 缺省 SELF）。
  const inc = await backend.simulate({ post_type: 'notice', notice_type: 'group_increase', sub_type: 'invite', group_id: 30001, user_id: 40020 });
  assert.equal((inc as any).operator_id, 10001);
  let members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  const added = members.find(member => member.user_id === 40020);
  assert.ok(added);
  assert.equal(added.nickname, 'mock-user-40020');
  assert.equal(added.role, 'member');
  assert.equal(added.group_id, 30001);
  // 已存在成员再次 group_increase：不重置名片与角色。
  await backend.simulate({ post_type: 'notice', notice_type: 'group_increase', sub_type: 'approve', group_id: 30001, user_id: 20001, operator_id: 20002 });
  assert.equal(last(events).operator_id, 20002);
  const existing = (await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 })).find(member => member.user_id === 20001);
  assert.equal(existing?.card, '梦梦');
  assert.equal(existing?.role, 'admin');

  // group_admin：set / unset 更新角色。
  await backend.simulate({ post_type: 'notice', notice_type: 'group_admin', sub_type: 'set', group_id: 30001, user_id: 40020 });
  members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.equal(members.find(member => member.user_id === 40020)?.role, 'admin');
  await backend.simulate({ post_type: 'notice', notice_type: 'group_admin', sub_type: 'unset', group_id: 30001, user_id: 40020 });
  members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.equal(members.find(member => member.user_id === 40020)?.role, 'member');
  // 群主不会被 unset 降级。
  await backend.simulate({ post_type: 'notice', notice_type: 'group_admin', sub_type: 'unset', group_id: 30001, user_id: 10001 });
  assert.equal((await call<any>(backend, 'get_group_info', { group_id: 30001 })).owner_id, 10001);
  members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.equal(members.find(member => member.user_id === 10001)?.role, 'owner');

  // group_card：更新名片并回填 card_old / card_new。
  const card = await backend.simulate({ post_type: 'notice', notice_type: 'group_card', group_id: 30001, user_id: 20001 });
  assert.equal((card as any).card_old, '梦梦');
  assert.equal((card as any).card_new, '');
  assert.equal((card as any).self_id, 10001);
  let member = await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20001 });
  assert.equal(member.card, '');
  const card2 = await backend.simulate({ post_type: 'notice', notice_type: 'group_card', group_id: 30001, user_id: 20001, card_new: '新名片' });
  assert.equal((card2 as any).card_old, '');
  assert.equal((card2 as any).card_new, '新名片');
  member = await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20001 });
  assert.equal(member.card, '新名片');
  const card3 = await backend.simulate({ post_type: 'notice', notice_type: 'group_card', group_id: 30001, user_id: 20001, card_old: '旧', card_new: '再改' });
  assert.equal((card3 as any).card_old, '旧');
  assert.equal((await call<any>(backend, 'get_group_member_info', { group_id: 30001, user_id: 20001 })).card, '再改');

  // group_ban：禁言 / 解禁；通知原样发出。
  const ban = await backend.simulate({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'ban', group_id: 30001, user_id: 20002, duration: 120 });
  assert.equal((ban as any).operator_id, 10001);
  assert.equal((ban as any).duration, 120);
  assert.equal((ban as any).user_id, 20002);
  const lift = await backend.simulate({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'lift_ban', group_id: 30001, user_id: 20002, duration: 120 });
  assert.equal((lift as any).duration, 0);
  assert.equal((lift as any).sub_type, 'lift_ban');
  // 全体禁言（user_id=0）也接受，不会改动成员状态。
  const wholeBan = await backend.simulate({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'ban', group_id: 30001, user_id: 0, duration: 60 });
  assert.equal((wholeBan as any).user_id, 0);

  // group_decrease：移除成员；operator 可覆盖。
  const dec = await backend.simulate({ post_type: 'notice', notice_type: 'group_decrease', sub_type: 'kick', group_id: 30001, user_id: 40020 });
  assert.equal((dec as any).operator_id, 10001);
  members = await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 });
  assert.equal(members.some(item => item.user_id === 40020), false);
  const dec2 = await backend.simulate({ post_type: 'notice', notice_type: 'group_decrease', sub_type: 'leave', group_id: 30001, user_id: 30004, operator_id: 20002 });
  assert.equal((dec2 as any).operator_id, 20002);
  assert.equal((await call<any[]>(backend, 'get_group_member_list', { group_id: 30001 })).some(item => item.user_id === 30004), false);

  // friend_add：好友已存在时保留昵称；新用户用 mock-user-<id> 补全。
  await backend.simulate({ post_type: 'notice', notice_type: 'friend_add', user_id: 20001 });
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).find(friend => friend.user_id === 20001)?.nickname, '小梦');
  await backend.simulate({ post_type: 'notice', notice_type: 'friend_add', user_id: 40030 });
  assert.equal((await call<any[]>(backend, 'get_friend_list', {})).find(friend => friend.user_id === 40030)?.nickname, 'mock-user-40030');

  // 撤回：group_recall / friend_recall 标记消息已撤回，之后 delete_msg 不再重复通知。
  const gm = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '群待撤回' });
  const recall = await backend.simulate({ post_type: 'notice', notice_type: 'group_recall', group_id: 30001, user_id: 20001, message_id: gm.message_id });
  assert.equal((recall as any).operator_id, 10001);
  const noticeCount = events.length;
  assert.equal(await call(backend, 'delete_msg', { message_id: gm.message_id }), null);
  assert.equal(events.length, noticeCount);
  await assert.rejects(() => call(backend, 'delete_msg', { message_id: 999999 }), hasRetcode(1404));

  const pm = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '私聊待撤回' });
  const friendRecall = await backend.simulate({ post_type: 'notice', notice_type: 'friend_recall', user_id: 20001, message_id: pm.message_id });
  assert.equal((friendRecall as any).self_id, 10001);
  assert.equal((friendRecall as any).user_id, 20001);
  const noticeCount2 = events.length;
  await call(backend, 'delete_msg', { message_id: pm.message_id });
  assert.equal(events.length, noticeCount2);

  // group_msg_emoji_like：可显式给 likes，省略时从已记录回应推导。
  const gm2 = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '表情' });
  await call(backend, 'set_msg_emoji_like', { message_id: gm2.message_id, emoji_id: '76' });
  const emojiNotice = await backend.simulate({ post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: 30001, user_id: 20002, message_id: gm2.message_id });
  assert.deepEqual((emojiNotice as any).likes, [{ emoji_id: '76', count: 1 }]);
  const explicitNotice = await backend.simulate({ post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: 30001, user_id: 20002, message_id: gm2.message_id, likes: [{ emoji_id: '128', count: 2 }] });
  assert.deepEqual((explicitNotice as any).likes, [{ emoji_id: '128', count: 2 }]);
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: 30001, user_id: 20002, message_id: gm2.message_id, likes: 'bad' } as never), hasRetcode(100));

  // 非法字段。
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_admin', sub_type: 'promote', group_id: 30001, user_id: 20002 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_increase', sub_type: 'kick', group_id: 30001, user_id: 20002 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_decrease', sub_type: 'ban', group_id: 30001, user_id: 20002 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'ban', group_id: 30001, user_id: -1, duration: 1 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'ban', group_id: 30001, user_id: 20002, duration: 'soon' } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_recall', group_id: 404, user_id: 20002, message_id: 1 }), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_card', group_id: 404, user_id: 20002 }), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: 404, user_id: 20002, message_id: 1 }), hasRetcode(1404));
});

test('simulate 校验：非法 notice / request / 消息输入返回错误', async () => {
  const backend = new MockBackend();
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'bogus' } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'notice', notice_type: 'notify', sub_type: 'bogus', user_id: 1 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'request', request_type: 'bogus', user_id: 1 } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 404, user_id: 1 } as never), hasRetcode(1404));
  await assert.rejects(() => backend.simulate({ message_type: 'group', group_id: 404, user_id: 20001, message: 'x' }), hasRetcode(1404));
  // 30002 默认关闭匿名：陌生人无法发言。
  await assert.rejects(() => backend.simulate({ message_type: 'group', group_id: 30002, user_id: 88888, message: 'x' }), hasRetcode(102));
  await assert.rejects(() => backend.simulate({ message_type: 'group', group_id: 30001, user_id: -1, message: 'x' } as never), hasRetcode(100));
  await assert.rejects(() => backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20001, message: [] }), hasRetcode(100));
});

test('历史消息包含机器人自己发出的私聊消息，并带一致的 user_id / target_id / group_id', async () => {
  const backend = new MockBackend();

  const sent = await call<{ message_id: number }>(backend, 'send_private_msg', { user_id: 20001, message: '我发出的私聊' });
  await backend.simulate({ message_type: 'private', user_id: 20001, message: '对方回复' });
  await call(backend, 'send_private_msg', { user_id: 20002, message: '别的会话' });

  const history = await call<any>(backend, 'get_friend_msg_history', { user_id: 20001, count: 20 });
  assert.equal(history.messages.length, 2);
  const [mine, theirs] = history.messages;
  assert.equal(mine.message_id, sent.message_id);
  assert.equal(mine.message_type, 'private');
  assert.equal(mine.user_id, 10001);
  assert.equal(mine.target_id, 20001);
  assert.equal(mine.message[0].data.text, '我发出的私聊');
  assert.equal(mine.sender.user_id, 10001);
  assert.equal(theirs.user_id, 20001);
  assert.equal(theirs.target_id, undefined);
  assert.equal(theirs.message[0].data.text, '对方回复');
  // count 截断取最新的消息。
  const limited = await call<any>(backend, 'get_friend_msg_history', { user_id: 20001, count: 1 });
  assert.equal(limited.messages.length, 1);
  assert.equal(limited.messages[0].message_id, theirs.message_id);
  await assert.rejects(() => call(backend, 'get_friend_msg_history', {}), hasRetcode(100));

  const g1 = await call<{ message_id: number }>(backend, 'send_group_msg', { group_id: 30001, message: '群里的我' });
  await backend.simulate({ message_type: 'group', group_id: 30001, user_id: 20002, message: '群里的阿岚' });
  await call(backend, 'send_group_msg', { group_id: 30002, message: '别的群' });
  const gh = await call<any>(backend, 'get_group_msg_history', { group_id: 30001, count: 20 });
  assert.equal(gh.messages.length, 2);
  assert.equal(gh.messages[0].message_id, g1.message_id);
  assert.equal(gh.messages[0].group_id, 30001);
  assert.equal(gh.messages[0].user_id, 10001);
  assert.equal(gh.messages[1].group_id, 30001);
  assert.equal(gh.messages[1].user_id, 20002);
  assert.equal(gh.messages[1].message[0].data.text, '群里的阿岚');
  await assert.rejects(() => call(backend, 'get_group_msg_history', { group_id: 404 }), hasRetcode(1404));
  await assert.rejects(() => call(backend, 'get_group_msg_history', {}), hasRetcode(100));
});

test('set_restart：校验 delay 秒并调用 restartHandler（默认空操作）', async () => {
  const backend = new MockBackend();
  // 默认空操作，不抛错。
  assert.equal(await call(backend, 'set_restart', {}), null);

  const delays: number[] = [];
  backend.restartHandler = seconds => delays.push(seconds);
  assert.equal(await call(backend, 'set_restart', {}), null);
  assert.equal(await call(backend, 'set_restart', { delay: 0 }), null);
  assert.equal(await call(backend, 'set_restart', { delay: 1.5 }), null);
  assert.equal(await call(backend, 'set_restart', { delay: '3' }), null);
  assert.deepEqual(delays, [0, 0, 1.5, 3]);

  for (const delay of [-1, 300.01, 301, 'abc', Number.NaN]) {
    await assert.rejects(() => call(backend, 'set_restart', { delay }), hasRetcode(100));
  }
  assert.deepEqual(delays, [0, 0, 1.5, 3], '非法 delay 不应触发重启钩子');
  assert.ok(backend.supportedActions.includes('set_restart'));
});
