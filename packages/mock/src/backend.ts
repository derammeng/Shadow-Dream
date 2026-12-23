import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ActionError,
  normalizeMessage,
  toCQCode,
  type Backend,
  type BackendActionContext,
  type BackendActionParams,
  type Capability,
  type ClientStatusNotice,
  type FileInfo,
  type FriendAddNotice,
  type FriendInfo,
  type FriendRecallNotice,
  type FriendRequest,
  type GroupAdminNotice,
  type GroupBanNotice,
  type GroupCardNotice,
  type GroupDecreaseNotice,
  type GroupFile,
  type GroupFolder,
  type GroupFileSystemInfo,
  type GroupHonorInfo,
  type GroupIncreaseNotice,
  type GroupInfo,
  type GroupMemberInfo,
  type GroupMsgEmojiLikeNotice,
  type GroupRecallNotice,
  type GroupRequest,
  type GroupUploadNotice,
  type HonorNotice,
  type LuckyKingNotice,
  type MessageInput,
  type MessageSegment,
  type NoticeEvent,
  type OfflineFileNotice,
  type OneBotEvent,
  type PokeNotice,
  type RequestEvent,
  type Role,
  type SelfInfo,
  type Sender,
  type SimulationInput,
} from '@shadowdream/core';

interface MockFriend {
  user_id: number;
  nickname: string;
  remark: string;
  sex: 'male' | 'female' | 'unknown';
  age: number;
}

interface MockMember {
  user_id: number;
  nickname: string;
  card: string;
  role: Role;
  join_time: number;
  last_sent_time: number;
  title?: string;
  shut_up_until?: number;
  /** 群消息发言计数（含模拟消息与机器人自己发出的消息），用于 get_group_honor_info。 */
  message_count: number;
}

interface MockGroup {
  group_id: number;
  name: string;
  owner_id: number;
  members: Map<number, MockMember>;
  whole_ban: boolean;
  max_member_count: number;
  /** 是否允许匿名聊天（set_group_anonymous）。 */
  anonymous_enabled: boolean;
  /** 匿名身份禁言表：anonymous flag -> 解禁时间戳（毫秒）。 */
  anonymous_bans: Map<string, number>;
  /** 群备注（set_group_remark）。 */
  remark: string;
  /** 群头像引用（set_group_portrait）。 */
  portrait?: string;
}

interface StoredMessage {
  id: number;
  message_type: 'private' | 'group';
  user_id: number;
  group_id?: number;
  target_id?: number;
  sender: Sender;
  message: MessageSegment[];
  raw_message: string;
  time: number;
  post_type: 'message' | 'message_sent';
  sub_type: 'friend' | 'normal' | 'anonymous';
  anonymous?: { id: number; name: string; flag: string };
  recalled: boolean;
}

/** 合并转发里的单个节点，字段对齐 OneBot 11 的 node 数据。 */
export interface ForwardNode {
  sender: { user_id: number; nickname: string };
  time: number;
  message: MessageSegment[];
  raw_message: string;
  message_id: number;
}

/** 待处理的好友请求（mock 扩展查询用）。 */
export interface PendingFriendRequest {
  flag: string;
  user_id: number;
  comment: string;
  time: number;
}

/** 待处理的加群/邀请请求（mock 扩展查询用）。 */
export interface PendingGroupRequest {
  flag: string;
  sub_type: 'add' | 'invite';
  group_id: number;
  user_id: number;
  comment: string;
  time: number;
}

interface IndexedMedia {
  kind: 'image' | 'record';
  file: string;
  url?: string;
  file_size?: number | string;
  file_name?: string;
  segment: MessageSegment;
}

/** get_essence_msg_list 返回的精华消息条目（对齐 NapCat 的 OB11 形状）。 */
export interface EssenceMessage {
  msg_seq: number;
  msg_random: number;
  sender_id: number;
  sender_nick: string;
  operator_id: number;
  operator_nick: string;
  message_id: number;
  operator_time: number;
  content: MessageSegment[];
}

interface StoredEssence extends EssenceMessage {
  group_id: number;
}

/** NapCat 群系统消息条目（get_group_system_msg / get_group_ignore_add_request）。 */
export interface GroupSystemMessage {
  request_id: number;
  invitor_uin: number;
  invitor_nick: string;
  group_id: number;
  message: string;
  group_name: string;
  checked: boolean;
  actor: number;
  requester_nick: string;
}

interface MockGroupFile extends GroupFile {
  folder_id?: string;
}

type WithoutBase<T> = Omit<T, 'time' | 'self_id'>;
type WithOptional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/**
 * mock 本地描述、core 的 `NoticeEvent` 暂未收录的 NapCat 扩展通知事件
 * （由 set_group_name / set_group_special_title / set_*_essence_msg 及 simulate 发出）。
 */
export interface MockTitleNotice {
  time: number;
  self_id: number;
  post_type: 'notice';
  notice_type: 'notify';
  sub_type: 'title';
  group_id: number;
  user_id: number;
  title: string;
}

export interface MockGroupNameNotice {
  time: number;
  self_id: number;
  post_type: 'notice';
  notice_type: 'notify';
  sub_type: 'group_name';
  group_id: number;
  user_id: number;
  /** 操作者（与 user_id 同源；NapCat/qqnt 事件里额外带出的字段）。 */
  op_id: number;
  name_new: string;
}

export interface MockGrayTipNotice {
  time: number;
  self_id: number;
  post_type: 'notice';
  notice_type: 'notify';
  sub_type: 'gray_tip';
  group_id?: number;
  user_id: number;
  message_id: number;
  busi_id: string;
  content: string;
  raw_info: string;
}

export interface MockEssenceNotice {
  time: number;
  self_id: number;
  post_type: 'notice';
  notice_type: 'essence';
  sub_type: 'add' | 'delete';
  group_id: number;
  user_id: number;
  sender_id: number;
  operator_id: number;
  message_id: number;
}

/** mock 发出但 core 的 `NoticeEvent` 暂未收录的扩展通知。 */
export type MockExtraNotice =
  | MockTitleNotice
  | MockGroupNameNotice
  | MockGrayTipNotice
  | MockEssenceNotice;

/** mock 可能发出的全部通知事件。 */
export type MockNoticeEvent = NoticeEvent | MockExtraNotice;

/**
 * `simulate` 支持的 notice 事件输入：字段与 core 的 `NoticeEvent` 一致，
 * 但省略 `time` / `self_id`（由后台填充）。`operator_id` 缺省为机器人自己，
 * `group_upload.file`、`group_card` 新旧名片、`group_msg_emoji_like.likes`
 * 可从当前状态推导。
 * 另支持 NapCat 扩展通知：notify/title、notify/group_name、notify/gray_tip、
 * essence（add / delete）。
 */
export type MockNoticeInput =
  | Omit<WithoutBase<GroupUploadNotice>, 'file' | 'user_id'> & { user_id?: number; file?: Partial<FileInfo> }
  | WithoutBase<GroupAdminNotice>
  | WithOptional<WithoutBase<GroupDecreaseNotice>, 'operator_id'>
  | WithOptional<WithoutBase<GroupIncreaseNotice>, 'operator_id'>
  | WithOptional<WithoutBase<GroupBanNotice>, 'operator_id'>
  | WithoutBase<FriendAddNotice>
  | WithOptional<WithoutBase<GroupRecallNotice>, 'operator_id'>
  | WithoutBase<FriendRecallNotice>
  | WithoutBase<PokeNotice>
  | WithoutBase<LuckyKingNotice>
  | WithoutBase<HonorNotice>
  | WithOptional<WithoutBase<GroupCardNotice>, 'card_old' | 'card_new'>
  | WithoutBase<OfflineFileNotice>
  | WithoutBase<ClientStatusNotice>
  | WithOptional<WithoutBase<GroupMsgEmojiLikeNotice>, 'likes'>
  | {
      post_type: 'notice';
      notice_type: 'notify';
      sub_type: 'title';
      group_id: number;
      user_id: number;
      title?: string;
    }
  | {
      post_type: 'notice';
      notice_type: 'notify';
      sub_type: 'group_name';
      group_id: number;
      user_id?: number;
      op_id?: number;
      name_new: string;
    }
  | {
      post_type: 'notice';
      notice_type: 'notify';
      sub_type: 'gray_tip';
      group_id?: number;
      user_id: number;
      content?: string;
      message_id?: number;
      busi_id?: string;
      raw_info?: string;
    }
  | {
      post_type: 'notice';
      notice_type: 'essence';
      sub_type: 'add' | 'delete';
      group_id: number;
      message_id: number;
      sender_id?: number;
      operator_id?: number;
    };

/** `simulate` 支持的 request 事件输入：flag 缺省时自动生成。 */
export type MockRequestInput =
  | {
      post_type: 'request';
      request_type: 'friend';
      user_id: number;
      comment?: string;
      flag?: string;
    }
  | {
      post_type: 'request';
      request_type: 'group';
      sub_type: 'add' | 'invite';
      group_id: number;
      user_id: number;
      comment?: string;
      flag?: string;
    };

/**
 * 模拟入站消息时可以额外携带匿名身份（OneBot 11 的发送/接收结构里没有这两个字段，
 * 仅用于在 mock 里指定陌生人匿名发言的 flag）。
 */
export type MockMessageInput = SimulationInput & {
  anonymous_flag?: string;
  anonymous?: string | { flag?: string };
};

export type MockSimulationInput = MockMessageInput | MockNoticeInput | MockRequestInput;

const SELF_ID = 10001;
const GROUP_FILE_BUSID = 102;
const GROUP_FILE_LIMIT = 10_000;
const GROUP_TOTAL_SPACE = 10 * 1024 * 1024 * 1024;
const GROUP_FILE_TTL_SECONDS = 7 * 24 * 3600;
const RECORD_FORMATS = ['mp3', 'wav', 'amr', 'silk', 'ogg', 'wma', 'm4a', 'spx', 'flac'] as const;
const HONOR_TYPES = ['all', 'talkative', 'performer', 'legend', 'emotion'] as const;

/**
 * 一个进程内的 QQ 模拟器：真的维护好友、群、成员、消息、请求、合并转发、
 * 表情回应与群文件状态，并通过与真实后端完全相同的 Backend 接口发事件、收 action。
 */
export class MockBackend implements Backend {
  readonly name = 'mock';
  readonly version = '0.5.0';
  readonly selfId = SELF_ID;
  readonly capabilities: ReadonlySet<Capability> = new Set<Capability>([
    'text',
    'face',
    'image',
    'record',
    'video',
    'file',
    'at',
    'reply',
    'forward',
    'poke',
    'group_admin',
    'group_file',
    'friend_request',
    'group_request',
  ]);

  readonly supportedActions = [
    'send_private_msg',
    'send_group_msg',
    'send_msg',
    'send_private_forward_msg',
    'send_group_forward_msg',
    'send_forward_msg',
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
    'get_friend_list',
    'get_group_list',
    'get_group_info',
    'get_group_member_info',
    'get_group_member_list',
    'get_stranger_info',
    'get_group_honor_info',
    'get_record',
    'get_image',
    'clean_cache',
    'set_restart',
    'get_friend_msg_history',
    'get_group_msg_history',
    'get_group_at_all_remain',
    'get_group_file_system_info',
    'get_group_root_files',
    'get_group_files_by_folder',
    'get_group_file_url',
    'upload_group_file',
    'delete_group_file',
    'get_online_clients',
    'get_guild_service_profile',
    'get_guild_list',
    'get_unidirectional_friend_list',
    'get_group_add_request',
    'get_friend_add_request',
    'set_msg_emoji_like',
    'get_emoji_likes',
    // NapCat / go-cqhttp 常用扩展 action（同样在 call() 中真实实现）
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

  /**
   * `set_restart` 的执行钩子。默认缺省为空操作；CLI / 测试可以注入真正的重启逻辑。
   * 与 core 的 `set_restart`（JSON 延迟 300ms 发送响应）不同，mock 的 `call()`
   * 直接同步调用该钩子并返回 null，由钩子自行决定是否/何时重启。
   */
  restartHandler?: (delaySeconds: number) => void;

  private readonly listeners = new Set<(event: OneBotEvent) => void>();
  private readonly friends = new Map<number, MockFriend>();
  private readonly groups = new Map<number, MockGroup>();
  private readonly messages = new Map<number, StoredMessage>();
  private nextMessageId = 1;

  // 合并转发
  private readonly forwards = new Map<string, ForwardNode[]>();
  private readonly forwardNodeRefs = new Map<string, ForwardNode>();
  private nextForwardId = 1;
  private nextForwardNodeMessageId = 1_000_000_000;
  private nextForwardNodeRef = 1;

  // 媒体索引（image / record）
  private readonly mediaIndex = new Map<string, IndexedMedia>();

  // 待处理请求
  private readonly pendingFriendRequests = new Map<string, PendingFriendRequest>();
  private readonly pendingGroupRequests = new Map<string, PendingGroupRequest>();
  private nextFriendRequestId = 1;
  private nextGroupRequestId = 1;

  // 群文件
  private readonly groupFiles = new Map<number, Map<string, MockGroupFile>>();
  private readonly groupFolders = new Map<number, Map<string, GroupFolder>>();
  private nextGroupFileId = 1;
  private nextGroupFolderId = 1;

  // 点赞与表情回应
  private readonly likes = new Map<number, number>();
  private readonly emojiLikes = new Map<number, Map<string, Set<number>>>();

  // 精华消息（按原消息 id 保存快照）
  private readonly essences = new Map<number, StoredEssence>();
  // 被拒绝的加群请求（get_group_ignore_add_request / get_group_system_msg 的 checked 项）
  private readonly ignoredGroupRequests = new Map<string, PendingGroupRequest>();
  // 会话已读标记：`private:<user_id>` / `group:<group_id>` → 已读到的最大消息 id
  private readonly readMarkers = new Map<string, number>();
  // 机器人自身资料（set_qq_profile / set_qq_avatar）
  private readonly selfProfile: {
    nickname: string;
    personal_note: string;
    sex: 0 | 1 | 2;
    avatar?: string;
  } = { nickname: '影梦', personal_note: '', sex: 0 };

  // 模拟上传通知里的自动文件名
  private nextUploadNoticeId = 1;

  constructor() {
    this.seed();
  }

  async start(): Promise<void> {
    // 模拟器没有外部连接，seed 已在构造函数完成。
  }

  async stop(): Promise<void> {
    this.listeners.clear();
  }

  onEvent(listener: (event: OneBotEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSelfInfo(): SelfInfo {
    return { user_id: SELF_ID, nickname: this.selfProfile.nickname, online: true };
  }

  getStatus() {
    return {
      online: true,
      good: true,
      stat: {
        packet_received: 0,
        packet_sent: 0,
        message_received: 0,
        message_sent: 0,
        last_message_time: 0,
      },
    };
  }

  /** mock 扩展：某用户累计收到的赞（send_like 的结果）。 */
  getReceivedLikes(userId: number): number {
    return this.likes.get(userId) ?? 0;
  }

  /** mock 扩展：机器人自身资料（set_qq_profile / set_qq_avatar 的结果）。 */
  getSelfProfile(): { nickname: string; personal_note: string; sex: 0 | 1 | 2; avatar: string } {
    return {
      nickname: this.selfProfile.nickname,
      personal_note: this.selfProfile.personal_note,
      sex: this.selfProfile.sex,
      avatar: this.selfProfile.avatar ?? '',
    };
  }

  /** mock 扩展：群备注（set_group_remark 的结果）。 */
  getGroupRemark(groupId: number): string {
    return this.groups.get(groupId)?.remark ?? '';
  }

  /** mock 扩展：群头像引用（set_group_portrait 的结果）。 */
  getGroupPortrait(groupId: number): string | undefined {
    return this.groups.get(groupId)?.portrait;
  }

  /** mock 扩展：会话已读到的最大消息 id（mark_*_msg_as_read 的结果）。 */
  getReadMarker(scope: 'private' | 'group', targetId: number): number | undefined {
    return this.readMarkers.get(`${scope}:${targetId}`);
  }

  /**
   * 开发/演示用的模拟入口：
   * - 普通消息输入（无 post_type）沿用 `SimulationInput`，返回 `{ message_id }`；
   * - notice 输入（`post_type: 'notice'`）返回实际发出的完整通知事件；
   * - request 输入（`post_type: 'request'`）记录为待处理请求并返回完整请求事件（含 flag）。
   */
  async simulate(input: MockSimulationInput): Promise<unknown> {
    if (typeof input === 'object' && input !== null && 'post_type' in input) {
      if (input.post_type === 'notice') return this.simulateNotice(input as MockNoticeInput);
      if (input.post_type === 'request') return this.simulateRequest(input as MockRequestInput);
    }
    return this.simulateMessage(input as SimulationInput);
  }

  private simulateMessage(input: SimulationInput): { message_id: number } {
    const userId = Number(input.user_id);
    if (!Number.isFinite(userId) || userId <= 0) {
      throw ActionError.badRequest('user_id 无效');
    }
    const message = normalizeMessage(input.message);
    if (message.length === 0) throw ActionError.badRequest('消息不能为空');

    if (input.message_type === 'group') {
      const groupId = Number(input.group_id);
      const group = this.groups.get(groupId);
      if (!group) throw ActionError.notFound(`群 ${groupId} 不存在`);
      const member = group.members.get(userId);
      let anonymous: { id: number; name: string; flag: string } | undefined;
      if (!member) {
        // 陌生人（非群成员）走匿名聊天：受匿名开关与匿名禁言约束。
        if (!group.anonymous_enabled) {
          throw ActionError.noPermission(`群 ${groupId} 未开启匿名聊天`);
        }
        const extra = input as SimulationInput & { anonymous_flag?: unknown; anonymous?: unknown };
        const flag = anonymousFlagOf(extra as unknown as Record<string, unknown>) || `mock-anon-${userId}`;
        const bannedUntil = group.anonymous_bans.get(flag);
        if (bannedUntil !== undefined) {
          if (bannedUntil > Date.now()) throw ActionError.noPermission(`匿名身份 ${flag} 已被禁言`);
          group.anonymous_bans.delete(flag);
        }
        const displayName = input.nickname || `群友${userId}`;
        anonymous = { id: 0, name: displayName, flag };
      }
      if (member) {
        member.last_sent_time = Math.floor(Date.now() / 1000);
      }
      const nickname = member?.card || member?.nickname || input.nickname || `群友${userId}`;
      const sender: Sender = {
        user_id: userId,
        nickname,
        card: member?.card ?? '',
        role: member?.role ?? 'member',
      };
      const record = this.createMessage({
        message_type: 'group',
        user_id: userId,
        group_id: groupId,
        sender,
        message,
        post_type: 'message',
        sub_type: member ? 'normal' : 'anonymous',
        anonymous: member ? undefined : anonymous,
      });
      this.emit(this.messageEvent(record));
      return { message_id: record.id };
    }

    let friend = this.friends.get(userId);
    if (!friend) {
      friend = {
        user_id: userId,
        nickname: input.nickname || `路人${userId}`,
        remark: '',
        sex: 'unknown',
        age: 0,
      };
      this.friends.set(userId, friend);
    }
    const sender: Sender = {
      user_id: friend.user_id,
      nickname: friend.nickname,
      card: '',
      role: 'member',
    };
    const record = this.createMessage({
      message_type: 'private',
      user_id: userId,
      sender,
      message,
      post_type: 'message',
    });
    this.emit(this.messageEvent(record));
    return { message_id: record.id };
  }

  private simulateNotice(input: MockNoticeInput): MockNoticeEvent {
    const now = Math.floor(Date.now() / 1000);
    switch (input.notice_type) {
      case 'group_upload': {
        const groupId = requiredId(input.group_id, 'group_id');
        this.requireGroup(groupId);
        const userId = input.user_id === undefined ? SELF_ID : requiredId(input.user_id, 'user_id');
        const rawFile = (input.file ?? {}) as Partial<FileInfo>;
        const name = firstNonEmptyString([rawFile.name]) ?? 'mock-upload.bin';
        const id = firstNonEmptyString([rawFile.id]) ?? `mock-upload-${this.nextUploadNoticeId++}`;
        const rawSize = Number(rawFile.size);
        const size = Number.isFinite(rawSize) && rawSize >= 0 ? Math.trunc(rawSize) : 0;
        const rawBusid = Number(rawFile.busid);
        const busid = Number.isFinite(rawBusid) && rawBusid > 0 ? Math.trunc(rawBusid) : GROUP_FILE_BUSID;
        const url = firstNonEmptyString([rawFile.url]);
        const file: FileInfo = {
          id,
          name,
          size,
          busid,
          ...(url === undefined ? {} : { url }),
        };
        const event: GroupUploadNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_upload',
          group_id: groupId,
          user_id: userId,
          file,
        };
        this.emit(event);
        return event;
      }
      case 'group_admin': {
        const groupId = requiredId(input.group_id, 'group_id');
        const group = this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const subType = input.sub_type;
        if (subType !== 'set' && subType !== 'unset') {
          throw ActionError.badRequest('sub_type 必须是 set 或 unset');
        }
        const member = group.members.get(userId) ?? this.addBasicMember(group, userId);
        if (member.role !== 'owner') member.role = subType === 'set' ? 'admin' : 'member';
        const event: GroupAdminNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_admin',
          sub_type: subType,
          group_id: groupId,
          user_id: userId,
        };
        this.emit(event);
        return event;
      }
      case 'group_decrease': {
        const groupId = requiredId(input.group_id, 'group_id');
        const group = this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const subType = input.sub_type;
        if (subType !== 'leave' && subType !== 'kick' && subType !== 'kick_me') {
          throw ActionError.badRequest('sub_type 必须是 leave、kick 或 kick_me');
        }
        const operatorId = input.operator_id === undefined
          ? SELF_ID
          : requiredId(input.operator_id, 'operator_id');
        group.members.delete(userId);
        const event: GroupDecreaseNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_decrease',
          sub_type: subType,
          group_id: groupId,
          operator_id: operatorId,
          user_id: userId,
        };
        this.emit(event);
        return event;
      }
      case 'group_increase': {
        const groupId = requiredId(input.group_id, 'group_id');
        const group = this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const subType = input.sub_type;
        if (subType !== 'approve' && subType !== 'invite') {
          throw ActionError.badRequest('sub_type 必须是 approve 或 invite');
        }
        const operatorId = input.operator_id === undefined
          ? SELF_ID
          : requiredId(input.operator_id, 'operator_id');
        this.addBasicMember(group, userId);
        const event: GroupIncreaseNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_increase',
          sub_type: subType,
          group_id: groupId,
          operator_id: operatorId,
          user_id: userId,
        };
        this.emit(event);
        return event;
      }
      case 'group_ban': {
        const groupId = requiredId(input.group_id, 'group_id');
        const group = this.requireGroup(groupId);
        const userId = nonNegativeInt(input.user_id, 'user_id');
        const duration = nonNegativeInt(input.duration, 'duration');
        const subType = input.sub_type;
        if (subType !== 'ban' && subType !== 'lift_ban') {
          throw ActionError.badRequest('sub_type 必须是 ban 或 lift_ban');
        }
        const operatorId = input.operator_id === undefined
          ? SELF_ID
          : requiredId(input.operator_id, 'operator_id');
        const effectiveDuration = subType === 'lift_ban' ? 0 : duration;
        if (userId > 0) {
          const member = group.members.get(userId);
          if (member) {
            member.shut_up_until = subType === 'ban'
              ? Date.now() + effectiveDuration * 1000
              : 0;
          }
        }
        const event: GroupBanNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_ban',
          sub_type: subType,
          group_id: groupId,
          operator_id: operatorId,
          user_id: userId,
          duration: effectiveDuration,
        };
        this.emit(event);
        return event;
      }
      case 'friend_add': {
        const userId = requiredId(input.user_id, 'user_id');
        if (!this.friends.has(userId)) {
          this.friends.set(userId, {
            user_id: userId,
            nickname: this.lookupNickname(userId) ?? `mock-user-${userId}`,
            remark: '',
            sex: 'unknown',
            age: 0,
          });
        }
        const event: FriendAddNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'friend_add',
          user_id: userId,
        };
        this.emit(event);
        return event;
      }
      case 'group_recall': {
        const groupId = requiredId(input.group_id, 'group_id');
        this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const messageId = requiredId(input.message_id, 'message_id');
        const operatorId = input.operator_id === undefined
          ? SELF_ID
          : requiredId(input.operator_id, 'operator_id');
        const record = this.messages.get(messageId);
        if (record && record.group_id === groupId) record.recalled = true;
        const event: GroupRecallNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_recall',
          group_id: groupId,
          operator_id: operatorId,
          user_id: userId,
          message_id: messageId,
        };
        this.emit(event);
        return event;
      }
      case 'friend_recall': {
        const userId = requiredId(input.user_id, 'user_id');
        const messageId = requiredId(input.message_id, 'message_id');
        const record = this.messages.get(messageId);
        if (record && record.message_type === 'private') record.recalled = true;
        const event: FriendRecallNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'friend_recall',
          user_id: userId,
          message_id: messageId,
        };
        this.emit(event);
        return event;
      }
      case 'notify': {
        const subType = input.sub_type;
        if (subType === 'poke') {
          const userId = requiredId(input.user_id, 'user_id');
          const targetId = requiredId(input.target_id, 'target_id');
          const groupId = input.group_id === undefined || input.group_id === null
            ? undefined
            : requiredId(input.group_id, 'group_id');
          if (groupId !== undefined) this.requireGroup(groupId);
          const event: PokeNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'poke',
            user_id: userId,
            target_id: targetId,
            ...(groupId === undefined ? {} : { group_id: groupId }),
          };
          this.emit(event);
          return event;
        }
        if (subType === 'lucky_king') {
          const groupId = requiredId(input.group_id, 'group_id');
          this.requireGroup(groupId);
          const userId = requiredId(input.user_id, 'user_id');
          const targetId = requiredId(input.target_id, 'target_id');
          const event: LuckyKingNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'lucky_king',
            group_id: groupId,
            user_id: userId,
            target_id: targetId,
          };
          this.emit(event);
          return event;
        }
        if (subType === 'honor') {
          const groupId = requiredId(input.group_id, 'group_id');
          this.requireGroup(groupId);
          const userId = requiredId(input.user_id, 'user_id');
          const honorType = input.honor_type;
          if (honorType !== 'talkative' && honorType !== 'performer' && honorType !== 'emotion') {
            throw ActionError.badRequest('honor_type 必须是 talkative、performer 或 emotion');
          }
          const event: HonorNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'honor',
            group_id: groupId,
            user_id: userId,
            honor_type: honorType,
          };
          this.emit(event);
          return event;
        }
        if (subType === 'title') {
          const groupId = requiredId(input.group_id, 'group_id');
          const group = this.requireGroup(groupId);
          const userId = requiredId(input.user_id, 'user_id');
          const member = group.members.get(userId) ?? this.addBasicMember(group, userId);
          const title = typeof input.title === 'string' ? input.title : (member.title ?? '');
          member.title = title;
          const event: MockTitleNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'title',
            group_id: groupId,
            user_id: userId,
            title,
          };
          this.emit(event);
          return event;
        }
        if (subType === 'group_name') {
          const groupId = requiredId(input.group_id, 'group_id');
          const group = this.requireGroup(groupId);
          const nameNew = requiredString(input.name_new, 'name_new');
          const userId = input.user_id === undefined || input.user_id === null
            ? SELF_ID
            : requiredId(input.user_id, 'user_id');
          const opId = input.op_id === undefined || input.op_id === null
            ? userId
            : requiredId(input.op_id, 'op_id');
          group.name = nameNew;
          const event: MockGroupNameNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'group_name',
            group_id: groupId,
            user_id: userId,
            op_id: opId,
            name_new: nameNew,
          };
          this.emit(event);
          return event;
        }
        if (subType === 'gray_tip') {
          const groupId = input.group_id === undefined || input.group_id === null
            ? undefined
            : requiredId(input.group_id, 'group_id');
          if (groupId !== undefined) this.requireGroup(groupId);
          const userId = requiredId(input.user_id, 'user_id');
          const content = typeof input.content === 'string' ? input.content : '';
          const messageId = input.message_id === undefined || input.message_id === null
            ? 0
            : nonNegativeInt(input.message_id, 'message_id');
          const busiId = typeof input.busi_id === 'string' ? input.busi_id : '';
          const rawInfo = typeof input.raw_info === 'string' ? input.raw_info : '';
          const event: MockGrayTipNotice = {
            time: now,
            self_id: SELF_ID,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'gray_tip',
            ...(groupId === undefined ? {} : { group_id: groupId }),
            user_id: userId,
            message_id: messageId,
            busi_id: busiId,
            content,
            raw_info: rawInfo,
          };
          this.emit(event);
          return event;
        }
        throw ActionError.badRequest(
          'notify 的 sub_type 必须是 poke、lucky_king、honor、title、group_name 或 gray_tip',
        );
      }
      case 'group_card': {
        const groupId = requiredId(input.group_id, 'group_id');
        const group = this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const member = group.members.get(userId) ?? this.addBasicMember(group, userId);
        const cardOld = typeof input.card_old === 'string' ? input.card_old : member.card;
        const cardNew = typeof input.card_new === 'string' ? input.card_new : '';
        member.card = cardNew;
        const event: GroupCardNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_card',
          group_id: groupId,
          user_id: userId,
          card_old: cardOld,
          card_new: cardNew,
        };
        this.emit(event);
        return event;
      }
      case 'offline_file': {
        const userId = requiredId(input.user_id, 'user_id');
        const rawFile = input.file as Partial<{ name: string; size: number; url: string }> | undefined;
        if (!rawFile || typeof rawFile !== 'object') {
          throw ActionError.badRequest('offline_file 需要 file 对象');
        }
        const name = firstNonEmptyString([rawFile.name]);
        const url = firstNonEmptyString([rawFile.url]);
        const rawSize = Number(rawFile.size);
        if (name === undefined) throw ActionError.badRequest('file.name 不能为空');
        if (url === undefined) throw ActionError.badRequest('file.url 不能为空');
        if (!Number.isFinite(rawSize) || rawSize < 0) throw ActionError.badRequest('file.size 必须是非负整数');
        const event: OfflineFileNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'offline_file',
          user_id: userId,
          file: { name, size: Math.trunc(rawSize), url },
        };
        this.emit(event);
        return event;
      }
      case 'client_status': {
        const online = parseBoolean(input.online);
        const good = parseBoolean(input.good);
        if (online === undefined) throw ActionError.badRequest('online 必须是布尔值');
        if (good === undefined) throw ActionError.badRequest('good 必须是布尔值');
        const event: ClientStatusNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'client_status',
          online,
          good,
        };
        this.emit(event);
        return event;
      }
      case 'group_msg_emoji_like': {
        const groupId = requiredId(input.group_id, 'group_id');
        this.requireGroup(groupId);
        const userId = requiredId(input.user_id, 'user_id');
        const messageId = requiredId(input.message_id, 'message_id');
        let likes: Array<{ emoji_id: string; count: number }>;
        if (input.likes === undefined) {
          // 未显式给出 likes 时，从 mock 已记录的表态状态推导。
          likes = this.emojiLikeSummaries(messageId);
        } else if (Array.isArray(input.likes)) {
          likes = input.likes.map(item => {
            const emojiId = firstNonEmptyString([item?.emoji_id]);
            const count = Number(item?.count);
            if (emojiId === undefined || !Number.isFinite(count) || count < 0) {
              throw ActionError.badRequest('likes 格式无效');
            }
            return { emoji_id: emojiId, count: Math.trunc(count) };
          });
        } else {
          throw ActionError.badRequest('likes 必须是数组');
        }
        const event: GroupMsgEmojiLikeNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_msg_emoji_like',
          group_id: groupId,
          user_id: userId,
          message_id: messageId,
          likes,
        };
        this.emit(event);
        return event;
      }
      case 'essence': {
        const groupId = requiredId(input.group_id, 'group_id');
        this.requireGroup(groupId);
        const messageId = requiredId(input.message_id, 'message_id');
        const record = this.messages.get(messageId);
        if (!record || record.message_type !== 'group' || record.group_id !== groupId) {
          throw ActionError.notFound(`群 ${groupId} 中不存在消息 ${messageId}`);
        }
        const subType = input.sub_type;
        if (subType !== 'add' && subType !== 'delete') {
          throw ActionError.badRequest('essence 的 sub_type 必须是 add 或 delete');
        }
        const senderId = input.sender_id === undefined || input.sender_id === null
          ? record.user_id
          : requiredId(input.sender_id, 'sender_id');
        const operatorId = input.operator_id === undefined || input.operator_id === null
          ? SELF_ID
          : requiredId(input.operator_id, 'operator_id');
        if (subType === 'add') {
          if (this.essences.has(messageId)) {
            throw ActionError.badRequest(`消息 ${messageId} 已经是精华消息`);
          }
          this.essences.set(messageId, this.essenceRecord(groupId, record, senderId, operatorId, now));
        } else if (!this.essences.delete(messageId)) {
          throw ActionError.notFound(`消息 ${messageId} 不是精华消息`);
        }
        const event: MockEssenceNotice = {
          time: now,
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'essence',
          sub_type: subType,
          group_id: groupId,
          user_id: senderId,
          sender_id: senderId,
          operator_id: operatorId,
          message_id: messageId,
        };
        this.emit(event);
        return event;
      }
      default: {
        const unknownType = (input as { notice_type?: unknown }).notice_type;
        throw ActionError.badRequest(`不支持的 notice_type：${String(unknownType)}`);
      }
    }
  }

  private simulateRequest(input: MockRequestInput): RequestEvent {
    const now = Math.floor(Date.now() / 1000);
    const requestType: unknown = (input as { request_type?: unknown }).request_type;
    const comment = typeof input.comment === 'string' ? input.comment : '';

    if (requestType === 'friend') {
      const friendInput = input as Extract<MockRequestInput, { request_type: 'friend' }>;
      const userId = requiredId(friendInput.user_id, 'user_id');
      const flag = this.claimRequestFlag(friendInput.flag, this.pendingFriendRequests, 'friend');
      const event: FriendRequest = {
        time: now,
        self_id: SELF_ID,
        post_type: 'request',
        request_type: 'friend',
        user_id: userId,
        comment,
        flag,
      };
      this.pendingFriendRequests.set(flag, { flag, user_id: userId, comment, time: now });
      this.emit(event);
      return event;
    }

    if (requestType === 'group') {
      const groupInput = input as Extract<MockRequestInput, { request_type: 'group' }>;
      const groupId = requiredId(groupInput.group_id, 'group_id');
      this.requireGroup(groupId);
      const userId = requiredId(groupInput.user_id, 'user_id');
      const subType = groupInput.sub_type;
      if (subType !== 'add' && subType !== 'invite') {
        throw ActionError.badRequest('sub_type 必须是 add 或 invite');
      }
      const flag = this.claimRequestFlag(groupInput.flag, this.pendingGroupRequests, 'group');
      // 重新模拟同一个 flag 时，之前的拒绝记录作废。
      this.ignoredGroupRequests.delete(flag);
      const event: GroupRequest = {
        time: now,
        self_id: SELF_ID,
        post_type: 'request',
        request_type: 'group',
        sub_type: subType,
        group_id: groupId,
        user_id: userId,
        comment,
        flag,
      };
      this.pendingGroupRequests.set(flag, {
        flag,
        sub_type: subType,
        group_id: groupId,
        user_id: userId,
        comment,
        time: now,
      });
      this.emit(event);
      return event;
    }

    throw ActionError.badRequest('request_type 必须是 friend 或 group');
  }

  async call(
    action: string,
    params: BackendActionParams,
    _context: BackendActionContext,
  ): Promise<unknown> {
    switch (action) {
      case 'send_private_msg':
        return this.sendPrivate(params);
      case 'send_group_msg':
        return this.sendGroup(params);
      case 'send_msg':
        return this.sendByType(params);
      case 'send_private_forward_msg':
        return this.sendForward(params, 'private');
      case 'send_group_forward_msg':
        return this.sendForward(params, 'group');
      case 'send_forward_msg':
        return this.sendForwardByType(params);
      case 'delete_msg':
        return this.deleteMessage(params);
      case 'get_msg':
        return this.getMessage(params);
      case 'get_forward_msg':
        return this.getForwardMessage(params);
      case 'send_like':
        return this.sendLike(params);
      case 'get_friend_list':
        return this.getFriendList();
      case 'get_group_list':
        return this.getGroupList();
      case 'get_group_info':
        return this.getGroupInfo(params);
      case 'get_group_member_info':
        return this.getGroupMemberInfo(params);
      case 'get_group_member_list':
        return this.getGroupMemberList(params);
      case 'get_stranger_info':
        return this.getStrangerInfo(params);
      case 'get_friend_msg_history':
        return this.getHistory(params, 'private');
      case 'get_group_msg_history':
        return this.getHistory(params, 'group');
      case 'set_group_kick':
        return this.kickMember(params);
      case 'set_group_ban':
        return this.banMember(params, false);
      case 'set_group_anonymous_ban':
        return this.setGroupAnonymousBan(params);
      case 'set_group_whole_ban':
        return this.banMember(params, true);
      case 'set_group_admin':
        return this.setAdmin(params);
      case 'set_group_anonymous':
        return this.setGroupAnonymous(params);
      case 'set_group_card':
        return this.setCard(params);
      case 'set_group_name':
        return this.setGroupName(params);
      case 'set_group_leave':
        return this.leaveGroup(params);
      case 'set_group_special_title':
        return this.setSpecialTitle(params);
      case 'set_friend_add_request':
        return this.setFriendAddRequest(params);
      case 'set_group_add_request':
        return this.setGroupAddRequest(params);
      case 'get_group_honor_info':
        return this.getHonorInfo(params);
      case 'get_group_at_all_remain':
        return {
          can_at_all: true,
          remain_at_all_count_for_group: 10,
          remain_at_all_count_for_uin: 10,
        };
      case 'get_group_file_system_info':
        return this.getGroupFileSystemInfo(params);
      case 'get_group_root_files':
        return this.getGroupRootFiles(params);
      case 'get_group_files_by_folder':
        return this.getGroupFilesByFolder(params);
      case 'get_group_file_url':
        return this.getGroupFileUrl(params);
      case 'upload_group_file':
        return this.uploadGroupFile(params);
      case 'delete_group_file':
        return this.deleteGroupFile(params);
      case 'get_online_clients':
        return {
          clients: [
            { app_id: 1001, device_name: 'Shadow Dream', device_kind: 'Desktop' },
          ],
        };
      case 'get_guild_service_profile':
        return {};
      case 'get_guild_list':
        return [];
      case 'get_unidirectional_friend_list':
        return [];
      case 'send_poke':
        return this.sendPokeAction(params, 'auto');
      case 'friend_poke':
        return this.sendPokeAction(params, 'friend');
      case 'group_poke':
        return this.sendPokeAction(params, 'group');
      case 'create_group_file_folder':
        return this.createGroupFileFolder(params);
      case 'delete_group_folder':
        return this.deleteGroupFolder(params);
      case 'set_essence_msg':
        return this.setEssenceMessage(params);
      case 'delete_essence_msg':
        return this.deleteEssenceMessage(params);
      case 'get_essence_msg_list':
        return this.getEssenceMsgList(params);
      case 'mark_msg_as_read':
        return this.markAsRead(params, 'any');
      case 'mark_private_msg_as_read':
        return this.markAsRead(params, 'private');
      case 'mark_group_msg_as_read':
        return this.markAsRead(params, 'group');
      case 'set_friend_remark':
        return this.setFriendRemark(params);
      case 'set_group_remark':
        return this.setGroupRemark(params);
      case 'get_group_system_msg':
        return this.getGroupSystemMsg(params);
      case 'get_group_ignore_add_request':
        return this.getGroupIgnoreAddRequest(params);
      case 'set_group_portrait':
        return this.setGroupPortrait(params);
      case 'set_qq_profile':
        return this.setQqProfile(params);
      case 'set_qq_avatar':
        return this.setQqAvatar(params);
      case 'get_group_add_request':
        return this.getGroupAddRequest(params);
      case 'get_friend_add_request':
        return this.getFriendAddRequest(params);
      case 'set_msg_emoji_like':
        return this.setMsgEmojiLike(params);
      case 'get_emoji_likes':
        return this.getEmojiLikes(params);
      case 'get_record':
        return this.getRecord(params);
      case 'get_image':
        return this.getImage(params);
      case 'clean_cache':
        return this.cleanCache();
      case 'set_restart':
        return this.setRestart(params);
      default:
        throw ActionError.unsupported(`mock 后端不支持 action：${action}`);
    }
  }

  /** 供 CLI 使用的只读快照。 */
  snapshot(): { friends: FriendInfo[]; groups: GroupInfo[] } {
    return {
      friends: this.getFriendList(),
      groups: this.getGroupList(),
    };
  }

  private sendPrivate(params: BackendActionParams): { message_id: number } {
    const userId = requiredId(params.user_id, 'user_id');
    const message = requiredMessage(params);
    const pokeResult = this.sendPokeOnly(message, { targetId: userId });
    if (pokeResult) return pokeResult;
    const record = this.createMessage({
      message_type: 'private',
      user_id: SELF_ID,
      target_id: userId,
      sender: this.selfSender(),
      message,
      post_type: 'message_sent',
    });
    this.emit(this.messageEvent(record));
    return { message_id: record.id };
  }

  private sendGroup(params: BackendActionParams): { message_id: number } {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const message = requiredMessage(params);
    const pokeResult = this.sendPokeOnly(message, { targetId: 0, group });
    if (pokeResult) return pokeResult;
    const record = this.createMessage({
      message_type: 'group',
      user_id: SELF_ID,
      group_id: group.group_id,
      sender: this.selfSender(group),
      message,
      post_type: 'message_sent',
    });
    this.emit(this.messageEvent(record));
    return { message_id: record.id };
  }

  private sendByType(params: BackendActionParams): { message_id: number } {
    const type = params.message_type;
    if (type === 'private' || (!type && params.user_id !== undefined)) {
      return this.sendPrivate(params);
    }
    if (type === 'group' || (!type && params.group_id !== undefined)) {
      return this.sendGroup(params);
    }
    throw ActionError.badRequest('send_msg 需要 message_type / group_id / user_id');
  }

  /**
   * 仅由 `poke` 段组成的消息：OneBot 11 里戳一戳是通知而不是聊天消息，
   * mock 不存储消息、不发 message_sent、也不返回真实 message_id（返回 0），
   * 而是为每个 poke 段发出一条 `notify/poke` 通知。
   * 目标解析顺序：data.target_id → data.qq → data.user_id → data.id（正整数）；
   * 私聊缺省为对端 user_id，群聊缺省为 0（未知目标）。
   * 混有其他消息段时，poke 按普通消息段保存，不发通知。
   */
  private sendPokeOnly(
    message: MessageSegment[],
    scope: { targetId: number; group?: MockGroup },
  ): { message_id: number } | null {
    if (message.length === 0 || !message.every(segment => segment.type === 'poke')) return null;
    const now = Math.floor(Date.now() / 1000);
    for (const segment of message) {
      const data = segment.data ?? {};
      const target = positiveInt(data.target_id)
        ?? positiveInt(data.qq)
        ?? positiveInt(data.user_id)
        ?? positiveInt(data.id)
        ?? (scope.group ? 0 : scope.targetId);
      this.emit({
        time: now,
        self_id: SELF_ID,
        post_type: 'notice',
        notice_type: 'notify',
        sub_type: 'poke',
        ...(scope.group ? { group_id: scope.group.group_id } : {}),
        user_id: SELF_ID,
        target_id: target,
      });
    }
    return { message_id: 0 };
  }

  private sendForward(params: BackendActionParams, type: 'private' | 'group'): { message_id: number } {
    const messages = params.messages;
    if (!Array.isArray(messages)) throw ActionError.badRequest('messages 必须是数组');
    if (messages.length === 0) throw ActionError.badRequest('messages 不能为空');
    const target = type === 'private'
      ? requiredId(params.user_id, 'user_id')
      : requiredId(params.group_id, 'group_id');
    const group = type === 'group' ? this.requireGroup(target) : undefined;
    const now = Math.floor(Date.now() / 1000);
    const nodes = this.buildForwardNodes(messages, now);
    if (nodes.length === 0) throw ActionError.badRequest('messages 中至少需要一个有效节点');
    const forwardId = `mock-forward-${this.nextForwardId++}`;
    this.forwards.set(forwardId, nodes);
    const record = this.createMessage({
      message_type: type,
      user_id: SELF_ID,
      ...(type === 'group' ? { group_id: target } : { target_id: target }),
      sender: this.selfSender(group),
      message: [{ type: 'forward', data: { id: forwardId } }],
      post_type: 'message_sent',
    });
    this.emit(this.messageEvent(record));
    return { message_id: record.id };
  }

  /**
   * NapCat `send_forward_msg` 无前缀别名：按 message_type / group_id / user_id
   * 判断会话类型，行为与 send_private_forward_msg / send_group_forward_msg 一致。
   */
  private sendForwardByType(params: BackendActionParams): { message_id: number } {
    const type = params.message_type;
    if (type === 'private' || (!type && params.user_id !== undefined)) {
      return this.sendForward(params, 'private');
    }
    if (type === 'group' || (!type && params.group_id !== undefined)) {
      return this.sendForward(params, 'group');
    }
    throw ActionError.badRequest('send_forward_msg 需要 message_type / group_id / user_id');
  }

  private buildForwardNodes(messages: unknown[], now: number): ForwardNode[] {
    const nodes: ForwardNode[] = [];
    for (const item of messages) {
      nodes.push(...this.buildForwardNode(item, now));
    }
    return nodes;
  }

  private buildForwardNode(item: unknown, now: number): ForwardNode[] {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw ActionError.badRequest('合并转发节点必须是对象');
    }
    const obj = item as Record<string, unknown>;
    if (obj.type === 'node') {
      const data = obj.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw ActionError.badRequest('node 节点缺少 data');
      }
      return this.buildForwardNodeFromData(data as Record<string, unknown>, now);
    }
    // 原始节点对象：已经是 { sender, message, ... } 形状。
    if (obj.sender && typeof obj.sender === 'object' && !Array.isArray(obj.sender)) {
      return [this.normalizeRawForwardNode(obj, now)];
    }
    // 直接给 node data（{ user_id, nickname, content }）的宽松写法。
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      return this.buildForwardNodeFromData(obj.data as Record<string, unknown>, now);
    }
    return this.buildForwardNodeFromData(obj, now);
  }

  private buildForwardNodeFromData(data: Record<string, unknown>, now: number): ForwardNode[] {
    const hasInline = data.content !== undefined || data.message !== undefined;
    const refId = firstNonEmptyString([data.id, data.res_id, data.resid]);
    if (!hasInline && refId !== undefined) {
      // 引用已存储的合并转发（展开其节点）或单个节点。
      return this.resolveForwardReference(refId);
    }
    if (!hasInline) throw ActionError.badRequest('合并转发节点需要 content / message 或 id');
    const userId = positiveInt(data.user_id ?? data.uin ?? data.qq) ?? SELF_ID;
    const nickname = firstNonEmptyString([data.nickname, data.name])
      ?? this.lookupNickname(userId)
      ?? `用户${userId}`;
    const message = normalizeMessage((data.content ?? data.message) as MessageInput);
    if (message.length === 0) throw ActionError.badRequest('合并转发节点内容不能为空');
    const rawTime = Number(data.time);
    const time = Number.isFinite(rawTime) && rawTime > 0 ? Math.trunc(rawTime) : now;
    return [this.createForwardNode({ userId, nickname, message, time })];
  }

  private normalizeRawForwardNode(obj: Record<string, unknown>, now: number): ForwardNode {
    const rawSender = obj.sender as Record<string, unknown>;
    const userId = positiveInt(rawSender.user_id ?? rawSender.uin ?? rawSender.qq) ?? SELF_ID;
    const nickname = firstNonEmptyString([rawSender.nickname, rawSender.card, rawSender.name])
      ?? this.lookupNickname(userId)
      ?? `用户${userId}`;
    const message = normalizeMessage((obj.message ?? obj.content) as MessageInput);
    if (message.length === 0) throw ActionError.badRequest('合并转发节点内容不能为空');
    const rawTime = Number(obj.time);
    const time = Number.isFinite(rawTime) && rawTime > 0 ? Math.trunc(rawTime) : now;
    const rawMessage = typeof obj.raw_message === 'string' ? obj.raw_message : undefined;
    const providedId = positiveInt(obj.message_id);
    return this.createForwardNode({
      userId,
      nickname,
      message,
      time,
      rawMessage,
      messageId: providedId,
    });
  }

  private createForwardNode(input: {
    userId: number;
    nickname: string;
    message: MessageSegment[];
    time: number;
    rawMessage?: string;
    messageId?: number;
  }): ForwardNode {
    let messageId = input.messageId;
    if (messageId === undefined) {
      while (this.forwardNodeRefs.has(String(this.nextForwardNodeMessageId))) {
        this.nextForwardNodeMessageId += 1;
      }
      messageId = this.nextForwardNodeMessageId++;
    }
    const node: ForwardNode = {
      sender: { user_id: input.userId, nickname: input.nickname },
      time: input.time,
      message: input.message.map(segment => ({ type: segment.type, data: { ...segment.data } })),
      raw_message: input.rawMessage ?? toCQCode(input.message),
      message_id: messageId,
    };
    const ref = `mock-node-${this.nextForwardNodeRef++}`;
    this.forwardNodeRefs.set(ref, node);
    this.forwardNodeRefs.set(String(messageId), node);
    this.indexMedia(node.message);
    return node;
  }

  private resolveForwardReference(id: string): ForwardNode[] {
    const stored = this.forwards.get(id);
    if (stored) return stored.map(node => cloneForwardNode(node));
    const node = this.forwardNodeRefs.get(id);
    if (node) return [cloneForwardNode(node)];
    throw ActionError.notFound(`找不到被引用的合并转发或节点：${id}`);
  }

  private getForwardMessage(params: BackendActionParams): { messages: ForwardNode[] } {
    const rawId = params.id ?? params.message_id;
    if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
      throw ActionError.badRequest('get_forward_msg 需要 id 或 message_id');
    }
    const id = String(rawId).trim();
    let nodes = this.forwards.get(id);
    // 也允许直接按节点引用（mock-node-N 或节点 message_id）读取单条节点。
    if (!nodes) {
      const single = this.forwardNodeRefs.get(id);
      if (single) nodes = [single];
    }
    if (!nodes) {
      // message_id 指向一条消息：若消息里含 forward 段，则解析其引用的合并转发。
      const numericId = Number(id);
      if (Number.isFinite(numericId) && Number.isInteger(numericId)) {
        const record = this.messages.get(numericId);
        if (record) {
          const forwardId = forwardIdOfMessage(record);
          if (forwardId === null) throw ActionError.notFound(`消息 ${numericId} 不包含合并转发`);
          nodes = this.forwards.get(forwardId);
        }
      }
    }
    if (!nodes) throw ActionError.notFound(`合并转发 ${id} 不存在`);
    return { messages: nodes.map(node => cloneForwardNode(node)) };
  }

  private deleteMessage(params: BackendActionParams): null {
    const id = requiredId(params.message_id, 'message_id');
    const record = this.messages.get(id);
    if (!record) throw ActionError.notFound(`消息 ${id} 不存在`);
    if (record.recalled) return null;
    record.recalled = true;

    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: record.message_type === 'group' ? 'group_recall' : 'friend_recall',
      ...(record.message_type === 'group'
        ? {
            group_id: record.group_id,
            operator_id: SELF_ID,
            user_id: record.sender.user_id,
            message_id: record.id,
          }
        : {
            user_id: record.message_type === 'private' && record.post_type === 'message'
              ? record.user_id
              : record.target_id ?? record.user_id,
            message_id: record.id,
          }),
    } as OneBotEvent);
    return null;
  }

  private getMessage(params: BackendActionParams) {
    const id = requiredId(params.message_id, 'message_id');
    const record = this.messages.get(id);
    if (!record) throw ActionError.notFound(`消息 ${id} 不存在`);
    return {
      message_id: record.id,
      real_id: record.id,
      sender: record.sender,
      time: record.time,
      message_type: record.message_type,
      message: record.message,
      raw_message: record.raw_message,
      message_format: 'array',
      ...(record.group_id === undefined ? {} : { group_id: record.group_id }),
      user_id: record.sender.user_id,
      ...(record.target_id === undefined ? {} : { target_id: record.target_id }),
    };
  }

  private sendLike(params: BackendActionParams): null {
    const userId = requiredId(params.user_id, 'user_id');
    const rawTimes = params.times === undefined || params.times === null ? 1 : Number(params.times);
    // OneBot 11：times 默认 1，最大 10；超出范围按旧行为夹紧。
    const times = Math.min(10, Math.max(1, Math.trunc(Number.isFinite(rawTimes) ? rawTimes : 1) || 1));
    if (!this.friends.has(userId) && !this.findMember(userId)) {
      throw ActionError.notFound(`用户 ${userId} 不存在`);
    }
    this.likes.set(userId, (this.likes.get(userId) ?? 0) + times);
    return null;
  }

  private getFriendList(): FriendInfo[] {
    return [...this.friends.values()].map(friend => ({
      user_id: friend.user_id,
      nickname: friend.nickname,
      remark: friend.remark,
      sex: friend.sex,
      age: friend.age,
    }));
  }

  private getGroupList(): GroupInfo[] {
    return [...this.groups.values()].map(group => this.groupInfo(group));
  }

  private getGroupInfo(params: BackendActionParams): GroupInfo {
    const groupId = requiredId(params.group_id, 'group_id');
    return this.groupInfo(this.requireGroup(groupId));
  }

  private getGroupMemberInfo(params: BackendActionParams) {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const group = this.requireGroup(groupId);
    const member = group.members.get(userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    return this.memberInfo(group, member);
  }

  private getGroupMemberList(params: BackendActionParams) {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    return [...group.members.values()].map(member => this.memberInfo(group, member));
  }

  private getStrangerInfo(params: BackendActionParams) {
    const userId = requiredId(params.user_id, 'user_id');
    const friend = this.friends.get(userId);
    if (friend) {
      return {
        user_id: friend.user_id,
        nickname: friend.nickname,
        sex: friend.sex,
        age: friend.age,
      };
    }
    const member = this.findMember(userId);
    if (member) {
      return {
        user_id: member.member.user_id,
        nickname: member.member.nickname,
        sex: 'unknown',
        age: 0,
      };
    }
    throw ActionError.notFound(`用户 ${userId} 不存在`);
  }

  private getHistory(params: BackendActionParams, type: 'private' | 'group') {
    const count = Math.min(100, Math.max(1, Number(params.count) || 20));
    const targetId = type === 'group'
      ? requiredId(params.group_id, 'group_id')
      : requiredId(params.user_id, 'user_id');
    if (type === 'group') this.requireGroup(targetId);
    const list = [...this.messages.values()]
      .filter(record => (type === 'group'
        ? record.group_id === targetId
        // 私聊：收到的消息 user_id 是对端；自己发出的消息 target_id 是对端。
        : record.message_type === 'private'
          && (record.user_id === targetId || record.target_id === targetId)))
      .slice(-count)
      .map(record => ({
        message_id: record.id,
        message_type: record.message_type,
        sender: record.sender,
        time: record.time,
        message: record.message,
        raw_message: record.raw_message,
        ...(record.group_id === undefined ? {} : { group_id: record.group_id }),
        user_id: record.sender.user_id,
        ...(record.target_id === undefined ? {} : { target_id: record.target_id }),
      }));
    return { messages: list };
  }

  private kickMember(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const group = this.requireGroup(groupId);
    if (!group.members.has(userId)) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    if (group.members.get(userId)?.role === 'owner') throw ActionError.noPermission('不能踢出群主');
    group.members.delete(userId);
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_decrease',
      sub_type: userId === SELF_ID ? 'kick_me' : 'kick',
      group_id: groupId,
      operator_id: SELF_ID,
      user_id: userId,
    });
    return null;
  }

  private banMember(params: BackendActionParams, whole: boolean): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const duration = Math.max(0, Math.min(30 * 24 * 3600, Number(params.duration) || 0));

    if (whole) {
      group.whole_ban = Boolean(params.enable);
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: SELF_ID,
        post_type: 'notice',
        notice_type: 'group_ban',
        sub_type: group.whole_ban ? 'ban' : 'lift_ban',
        group_id: groupId,
        operator_id: SELF_ID,
        user_id: 0,
        duration: group.whole_ban ? duration || 0 : 0,
      });
      return null;
    }

    const userId = requiredId(params.user_id, 'user_id');
    const member = group.members.get(userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    if (member.role === 'owner') throw ActionError.noPermission('不能禁言群主');
    member.shut_up_until = duration > 0 ? Date.now() + duration * 1000 : 0;
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_ban',
      sub_type: duration > 0 ? 'ban' : 'lift_ban',
      group_id: groupId,
      operator_id: SELF_ID,
      user_id: userId,
      duration,
    });
    return null;
  }

  /**
   * 开关群匿名聊天。匿名状态存于 MockGroup，仅影响“非群成员通过模拟入口发群消息”。
   */
  private setGroupAnonymous(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    group.anonymous_enabled = requiredBoolean(params.enable, 'enable');
    return null;
  }

  /**
   * 禁言/解禁匿名身份。OneBot 11 没有“匿名禁言”专用通知，
   * 这里用通用的 `group_ban` 通知表示，`user_id` 固定为 0（匿名身份没有 QQ 号），
   * `operator_id` 为机器人自己，`duration` 为秒数（解禁时为 0）。
   */
  private setGroupAnonymousBan(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const flag = anonymousFlagOf(params);
    if (flag === '') throw ActionError.badRequest('anonymous_flag 不能为空');
    const rawDuration = params.duration;
    const duration = rawDuration === undefined || rawDuration === null || rawDuration === ''
      ? 1800
      : nonNegativeInt(rawDuration, 'duration');
    if (duration > 0) {
      group.anonymous_bans.set(flag, Date.now() + duration * 1000);
    } else {
      group.anonymous_bans.delete(flag);
    }
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_ban',
      sub_type: duration > 0 ? 'ban' : 'lift_ban',
      group_id: groupId,
      operator_id: SELF_ID,
      user_id: 0,
      duration: duration > 0 ? duration : 0,
    });
    return null;
  }

  private setAdmin(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const group = this.requireGroup(groupId);
    const member = group.members.get(userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    if (member.role === 'owner') throw ActionError.noPermission('群主不能设置为管理员');
    const enable = Boolean(params.enable);
    member.role = enable ? 'admin' : 'member';
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_admin',
      sub_type: enable ? 'set' : 'unset',
      group_id: groupId,
      user_id: userId,
    });
    return null;
  }

  private setCard(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const group = this.requireGroup(groupId);
    const member = group.members.get(userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    const oldCard = member.card;
    member.card = typeof params.card === 'string' ? params.card : '';
    if (oldCard !== member.card) {
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: SELF_ID,
        post_type: 'notice',
        notice_type: 'group_card',
        group_id: groupId,
        user_id: userId,
        card_old: oldCard,
        card_new: member.card,
      });
    }
    return null;
  }

  private setGroupName(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const name = typeof params.group_name === 'string' ? params.group_name.trim() : '';
    if (!name) throw ActionError.badRequest('group_name 不能为空');
    group.name = name;
    // 改群名成功后同步一条 notify/group_name 通知（user_id / op_id 都是机器人自己）。
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'group_name',
      group_id: groupId,
      user_id: SELF_ID,
      op_id: SELF_ID,
      name_new: name,
    });
    return null;
  }

  private leaveGroup(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    group.members.delete(SELF_ID);
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_decrease',
      sub_type: 'leave',
      group_id: groupId,
      operator_id: SELF_ID,
      user_id: SELF_ID,
    });
    return null;
  }

  private setSpecialTitle(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const group = this.requireGroup(groupId);
    const member = group.members.get(userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    member.title = typeof params.special_title === 'string' ? params.special_title : '';
    // 改头衔成功后同步一条 notify/title 通知（user_id 是被设置头衔的成员）。
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'title',
      group_id: groupId,
      user_id: userId,
      title: member.title,
    });
    return null;
  }

  // ---------------------------------------------------------------------------
  // 好友 / 加群请求
  // ---------------------------------------------------------------------------

  private claimRequestFlag(
    provided: unknown,
    pending: Map<string, unknown>,
    kind: 'friend' | 'group',
  ): string {
    let flag: string;
    if (provided === undefined || provided === null || String(provided).trim() === '') {
      do {
        flag = kind === 'friend'
          ? `mock-friend-${this.nextFriendRequestId++}`
          : `mock-group-${this.nextGroupRequestId++}`;
      } while (pending.has(flag));
    } else {
      flag = String(provided).trim();
    }
    if (pending.has(flag)) throw ActionError.badRequest(`请求 flag 已存在：${flag}`);
    return flag;
  }

  /**
   * mock 扩展查询：返回待处理的好友请求数组（可按 flag / user_id 过滤）。
   * OneBot 11 官方没有查询待处理请求的 action，官方只有 set_friend_add_request。
   */
  private getFriendAddRequest(params: BackendActionParams): PendingFriendRequest[] {
    const flag = optionalString(params.flag);
    const userId = optionalId(params.user_id, 'user_id');
    return [...this.pendingFriendRequests.values()]
      .filter(item => (flag === undefined || item.flag === flag)
        && (userId === undefined || item.user_id === userId))
      .map(item => ({ ...item }));
  }

  /**
   * mock 扩展查询：返回待处理的加群/邀请请求数组
   * （可按 flag / user_id / group_id / sub_type 过滤）。
   */
  private getGroupAddRequest(params: BackendActionParams): PendingGroupRequest[] {
    const flag = optionalString(params.flag);
    const userId = optionalId(params.user_id, 'user_id');
    const groupId = optionalId(params.group_id, 'group_id');
    const subType = optionalString(params.sub_type);
    if (subType !== undefined && subType !== 'add' && subType !== 'invite') {
      throw ActionError.badRequest('sub_type 必须是 add 或 invite');
    }
    return [...this.pendingGroupRequests.values()]
      .filter(item => (flag === undefined || item.flag === flag)
        && (userId === undefined || item.user_id === userId)
        && (groupId === undefined || item.group_id === groupId)
        && (subType === undefined || item.sub_type === subType))
      .map(item => ({ ...item }));
  }

  /**
   * 处理好友请求：approve 为 true 时把对方加入好友（昵称优先取 remark），
   * 并发 friend_add 通知；拒绝只移除待处理请求。未知 flag 返回 1404。
   */
  private setFriendAddRequest(params: BackendActionParams): null {
    const flag = requiredString(params.flag, 'flag');
    const pending = this.pendingFriendRequests.get(flag);
    if (!pending) throw ActionError.notFound(`好友请求 ${flag} 不存在`);
    // 与 NapCat 对齐：approve 缺省视为 true（只有显式 false 才拒绝）。
    const approve = booleanOrDefault(params.approve, true, 'approve');
    const remark = typeof params.remark === 'string' ? params.remark.trim() : '';
    this.pendingFriendRequests.delete(flag);
    if (!approve) return null;

    const existing = this.friends.get(pending.user_id);
    const friend: MockFriend = {
      user_id: pending.user_id,
      nickname: remark || existing?.nickname || `mock-user-${pending.user_id}`,
      remark: remark || existing?.remark || '',
      sex: existing?.sex ?? 'unknown',
      age: existing?.age ?? 0,
    };
    this.friends.set(friend.user_id, friend);
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'friend_add',
      user_id: friend.user_id,
    });
    return null;
  }

  /**
   * 处理加群/邀请请求：approve 为 true 时把用户加入群（已存在则保留原成员信息），
   * 并发 group_increase 通知——`add` 请求对应 sub_type 'approve'，
   * `invite` 请求对应 sub_type 'invite'，operator_id 均为机器人自己。
   * 拒绝只移除待处理请求，不发通知。未知 flag 返回 1404。
   * OneBot 11 规定 sub_type 必填；mock 在省略时按待处理请求自身的 sub_type 处理，
   * 显式传入时必须是 add / invite 且与请求一致。
   */
  private setGroupAddRequest(params: BackendActionParams): null {
    const flag = requiredString(params.flag, 'flag');
    const pending = this.pendingGroupRequests.get(flag);
    if (!pending) throw ActionError.notFound(`群请求 ${flag} 不存在`);
    const rawSubType = params.sub_type;
    if (rawSubType !== undefined && rawSubType !== null && rawSubType !== '') {
      if (rawSubType !== 'add' && rawSubType !== 'invite') {
        throw ActionError.badRequest('sub_type 必须是 add 或 invite');
      }
      if (rawSubType !== pending.sub_type) {
        throw ActionError.badRequest(`sub_type 与待处理请求不一致：期望 ${pending.sub_type}`);
      }
    }
    // 与 NapCat 对齐：approve 缺省视为 true（只有显式 false 才拒绝）；
    // reason 在 mock 中不产生事件，仅接受并忽略。
    const approve = booleanOrDefault(params.approve, true, 'approve');
    this.pendingGroupRequests.delete(flag);
    if (!approve) {
      // 被拒绝的加群申请（sub_type 'add'）记录为已处理，供
      // get_group_ignore_add_request / get_group_system_msg 返回 checked: true；
      // 邀请请求（'invite'）被拒绝不进入忽略列表。
      if (pending.sub_type === 'add') this.ignoredGroupRequests.set(flag, { ...pending });
      return null;
    }
    this.ignoredGroupRequests.delete(flag);

    const group = this.requireGroup(pending.group_id);
    this.addBasicMember(group, pending.user_id);
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_increase',
      sub_type: pending.sub_type === 'invite' ? 'invite' : 'approve',
      group_id: group.group_id,
      operator_id: SELF_ID,
      user_id: pending.user_id,
    });
    return null;
  }

  // ---------------------------------------------------------------------------
  // 群荣誉与表情回应
  // ---------------------------------------------------------------------------

  /**
   * 群荣誉：按成员累计发言数（含模拟消息与机器人自己发的群消息）生成
   * `current_talkative` 与按发言数降序的 `talkative_list`；
   * `performer_list` / `legend_list` / `emotion_list` 暂为空数组。
   * `type` 可选 all / talkative / performer / legend / emotion，默认 all。
   */
  private getHonorInfo(params: BackendActionParams): GroupHonorInfo {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const rawType = params.type;
    const type = rawType === undefined || rawType === null || rawType === ''
      ? 'all'
      : String(rawType);
    if (!(HONOR_TYPES as readonly string[]).includes(type)) {
      throw ActionError.badRequest(`不支持的群荣誉类型：${type}`);
    }
    const wantTalkative = type === 'all' || type === 'talkative';
    const ranked = [...group.members.values()]
      .filter(member => member.message_count > 0)
      .sort((a, b) => b.message_count - a.message_count || a.user_id - b.user_id);
    const talkativeList = wantTalkative
      ? ranked.map(member => ({
          user_id: member.user_id,
          nickname: member.nickname,
          avatar: '',
          description: `今日发言 ${member.message_count} 条`,
        }))
      : [];
    const top = ranked[0];
    const currentTalkative = wantTalkative && top
      ? { user_id: top.user_id, nickname: top.nickname, avatar: '', day_count: 1 }
      : undefined;
    return {
      group_id: groupId,
      ...(currentTalkative === undefined ? {} : { current_talkative: currentTalkative }),
      talkative_list: talkativeList,
      performer_list: [],
      legend_list: [],
      emotion_list: [],
    };
  }

  private emojiLikeSummaries(messageId: number): Array<{ emoji_id: string; count: number }> {
    const byEmoji = this.emojiLikes.get(messageId);
    if (!byEmoji) return [];
    const list: Array<{ emoji_id: string; count: number }> = [];
    for (const [emojiId, users] of byEmoji) {
      if (users.size > 0) list.push({ emoji_id: emojiId, count: users.size });
    }
    return list;
  }

  /**
   * 给消息点/取消表情回应。mock 以“机器人自己”为唯一操作者，按
   * (message_id, emoji_id) 做开关语义：重复 set:true 幂等，set:false 取消。
   * 只有群消息在新增表情回应（toggled on）时才发 `group_msg_emoji_like` 通知；
   * 取消时不发通知。
   */
  private setMsgEmojiLike(params: BackendActionParams): null {
    const messageId = requiredId(params.message_id, 'message_id');
    const record = this.messages.get(messageId);
    if (!record) throw ActionError.notFound(`消息 ${messageId} 不存在`);
    const emojiId = requiredEmojiId(params.emoji_id);
    let set = true;
    if (params.set !== undefined && params.set !== null && params.set !== '') {
      const parsed = parseBoolean(params.set);
      if (parsed === undefined) throw ActionError.badRequest('set 必须是布尔值');
      set = parsed;
    }

    if (set) {
      let byEmoji = this.emojiLikes.get(messageId);
      if (!byEmoji) {
        byEmoji = new Map();
        this.emojiLikes.set(messageId, byEmoji);
      }
      let users = byEmoji.get(emojiId);
      if (!users) {
        users = new Set();
        byEmoji.set(emojiId, users);
      }
      const toggledOn = !users.has(SELF_ID);
      users.add(SELF_ID);
      if (toggledOn && record.message_type === 'group' && record.group_id !== undefined) {
        this.emit({
          time: Math.floor(Date.now() / 1000),
          self_id: SELF_ID,
          post_type: 'notice',
          notice_type: 'group_msg_emoji_like',
          group_id: record.group_id,
          user_id: SELF_ID,
          message_id: messageId,
          likes: this.emojiLikeSummaries(messageId),
        });
      }
      return null;
    }

    const byEmoji = this.emojiLikes.get(messageId);
    if (byEmoji) {
      const users = byEmoji.get(emojiId);
      if (users) {
        users.delete(SELF_ID);
        if (users.size === 0) byEmoji.delete(emojiId);
      }
      if (byEmoji.size === 0) this.emojiLikes.delete(messageId);
    }
    return null;
  }

  /**
   * 查询消息上的表情回应：`[{ emoji_id, count }]`（可用 emoji_id 过滤）。
   * 没有回应或消息不存在时返回空数组。
   */
  private getEmojiLikes(params: BackendActionParams): Array<{ emoji_id: string; count: number }> {
    const messageId = requiredId(params.message_id, 'message_id');
    const filterEmoji = params.emoji_id === undefined || params.emoji_id === null || params.emoji_id === ''
      ? undefined
      : String(params.emoji_id).trim();
    return this.emojiLikeSummaries(messageId)
      .filter(item => filterEmoji === undefined || filterEmoji === '' || item.emoji_id === filterEmoji);
  }

  // ---------------------------------------------------------------------------
  // 图片 / 语音（get_image / get_record）
  // ---------------------------------------------------------------------------

  /**
   * 获取图片。优先命中消息/合并转发节点里出现过的 image 段索引，
   * 返回 `{ file, url?, file_size?, file_name? }`；未命中索引时，
   * http(s) URL 回显 `{ file, url }`，本地已存在的绝对路径回显 `{ file }`，
   * 其余情况返回 1404。
   */
  private getImage(params: BackendActionParams): {
    file: string;
    url?: string;
    file_size?: string;
    file_name?: string;
  } {
    const file = requiredFileRef(params);
    const indexed = this.lookupMedia(file, 'image');
    if (indexed) {
      const url = indexed.url ?? (isHttpUrl(indexed.file) ? indexed.file : undefined);
      return {
        file: indexed.file,
        ...(url === undefined ? {} : { url }),
        ...(indexed.file_size === undefined ? {} : { file_size: String(indexed.file_size) }),
        ...(indexed.file_name === undefined ? {} : { file_name: indexed.file_name }),
      };
    }
    if (isHttpUrl(file)) return { file, url: file };
    if (isExistingAbsoluteFile(file)) return { file };
    throw ActionError.notFound(`图片 ${file} 不存在`);
  }

  /**
   * 获取语音。`out_format` 缺省按 'mp3' 处理，支持 mp3/wav/amr/silk/ogg/
   * wma/m4a/spx/flac。mock 不做真实转码：把源引用追加扩展名作为伪输出路径
   * （与 NapCat 的 `${inputFile}.${out_format}` 形式一致），`url` 同 `file`，
   * `base64` 是纯文本标记 `mock-record:<源引用>#<格式>` 的 base64 编码。
   * 源文件优先命中 record 段索引，也接受 http(s) URL 或已存在的绝对路径；
   * 找不到返回 1404。
   */
  private getRecord(params: BackendActionParams): {
    file: string;
    url: string;
    base64: string;
  } {
    const file = requiredFileRef(params);
    const outFormat = resolveRecordFormat(params.out_format);
    const indexed = this.lookupMedia(file, 'record');
    let source: string;
    if (indexed) {
      source = indexed.file;
    } else if (isHttpUrl(file) || isExistingAbsoluteFile(file)) {
      source = file;
    } else {
      throw ActionError.notFound(`语音 ${file} 不存在`);
    }
    const outputFile = `${source}.${outFormat}`;
    return {
      file: outputFile,
      url: outputFile,
      base64: Buffer.from(`mock-record:${source}#${outFormat}`, 'utf8').toString('base64'),
    };
  }

  private lookupMedia(file: string, kind: 'image' | 'record'): IndexedMedia | undefined {
    const direct = this.mediaIndex.get(file);
    if (direct && direct.kind === kind) return direct;
    const name = fileNameOf(file);
    if (name !== undefined) {
      const byName = this.mediaIndex.get(name);
      if (byName && byName.kind === kind) return byName;
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // 群文件
  // ---------------------------------------------------------------------------

  private getGroupFilesMap(groupId: number): Map<string, MockGroupFile> | undefined {
    return this.groupFiles.get(groupId);
  }

  private uploadGroupFile(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    const file = requiredString(params.file, 'file');
    const name = requiredString(params.name, 'name');
    const now = Math.floor(Date.now() / 1000);

    let fileSize = 0;
    const rawSize = params.file_size ?? params.size;
    if (typeof rawSize === 'number' && Number.isFinite(rawSize)) {
      fileSize = Math.max(0, Math.trunc(rawSize));
    } else if (typeof rawSize === 'string' && rawSize.trim() !== '' && Number.isFinite(Number(rawSize))) {
      fileSize = Math.max(0, Math.trunc(Number(rawSize)));
    } else {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) fileSize = stat.size;
      } catch {
        // 不是本地可读文件（URL / base64 / mock 路径）时大小按 0 处理。
      }
    }

    const rawFolder = params.folder ?? params.folder_id;
    const rawFolderName = typeof params.folder_name === 'string' ? params.folder_name.trim() : undefined;
    const folderId = this.ensureGroupFolder(group, rawFolder, rawFolderName);
    const fileId = `mock-file-${this.nextGroupFileId++}`;
    const record: MockGroupFile = {
      file_id: fileId,
      file_name: name,
      busid: GROUP_FILE_BUSID,
      file_size: fileSize,
      upload_time: now,
      dead_time: now + GROUP_FILE_TTL_SECONDS,
      modify_time: now,
      download_times: 0,
      uploader: SELF_ID,
      uploader_name: this.selfProfile.nickname,
      folder_id: folderId,
    };
    let files = this.groupFiles.get(groupId);
    if (!files) {
      files = new Map();
      this.groupFiles.set(groupId, files);
    }
    files.set(fileId, record);
    this.emit({
      time: now,
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'group_upload',
      group_id: groupId,
      user_id: SELF_ID,
      file: { id: fileId, name, size: fileSize, busid: GROUP_FILE_BUSID },
    });
    return null;
  }

  private getGroupRootFiles(params: BackendActionParams): { files: GroupFile[]; folders: GroupFolder[] } {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const files = [...(this.getGroupFilesMap(groupId)?.values() ?? [])]
      .filter(file => file.folder_id === undefined)
      .map(publicGroupFile);
    const folders = [...(this.groupFolders.get(groupId)?.values() ?? [])]
      .map(folder => this.folderInfo(groupId, folder));
    return { files, folders };
  }

  private getGroupFilesByFolder(params: BackendActionParams): { files: GroupFile[]; folders: GroupFolder[] } {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const rawFolder = params.folder_id ?? params.folder;
    const folderId = rawFolder === undefined || rawFolder === null ? '' : String(rawFolder).trim();
    // 省略 folder_id（或传根目录 '/'）时返回根目录内容；未知文件夹返回空列表。
    if (folderId === '' || folderId === '/') return this.getGroupRootFiles(params);
    const files = [...(this.getGroupFilesMap(groupId)?.values() ?? [])]
      .filter(file => file.folder_id === folderId)
      .map(publicGroupFile);
    return { files, folders: [] };
  }

  private getGroupFileSystemInfo(params: BackendActionParams): GroupFileSystemInfo {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const files = [...(this.getGroupFilesMap(groupId)?.values() ?? [])];
    const usedSpace = files.reduce((sum, file) => sum + file.file_size, 0);
    return {
      file_count: files.length,
      limit_count: GROUP_FILE_LIMIT,
      used_space: usedSpace,
      total_space: GROUP_TOTAL_SPACE,
    };
  }

  private getGroupFileUrl(params: BackendActionParams): { url: string } {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const fileId = requiredString(params.file_id, 'file_id');
    const file = this.getGroupFilesMap(groupId)?.get(fileId);
    if (!file) throw ActionError.notFound(`群文件 ${fileId} 不存在`);
    return { url: `mock://group-file/${fileId}` };
  }

  private deleteGroupFile(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const fileId = requiredString(params.file_id, 'file_id');
    const files = this.getGroupFilesMap(groupId);
    if (!files || !files.delete(fileId)) throw ActionError.notFound(`群文件 ${fileId} 不存在`);
    return null;
  }

  private ensureGroupFolder(group: MockGroup, rawFolder: unknown, folderName?: string): string | undefined {
    const folderId = rawFolder === undefined || rawFolder === null ? '' : String(rawFolder).trim();
    // '/' 表示根目录；不存在的 folder id 自动创建同名文件夹，便于 mock 测试目录结构。
    if (folderId === '' || folderId === '/') return undefined;
    let folders = this.groupFolders.get(group.group_id);
    if (!folders) {
      folders = new Map();
      this.groupFolders.set(group.group_id, folders);
    }
    if (!folders.has(folderId)) {
      folders.set(folderId, {
        folder_id: folderId,
        folder_name: folderName || folderId,
        create_time: Math.floor(Date.now() / 1000),
        creator: SELF_ID,
        creator_name: this.selfProfile.nickname,
        total_file_count: 0,
      });
    }
    return folderId;
  }

  private folderInfo(groupId: number, folder: GroupFolder): GroupFolder {
    const count = [...(this.getGroupFilesMap(groupId)?.values() ?? [])]
      .filter(file => file.folder_id === folder.folder_id)
      .length;
    return {
      folder_id: folder.folder_id,
      folder_name: folder.folder_name,
      create_time: folder.create_time,
      creator: folder.creator,
      creator_name: folder.creator_name,
      total_file_count: count,
    };
  }

  // ---------------------------------------------------------------------------
  // NapCat 扩展 action：戳一戳 / 精华消息 / 群文件目录 / 已读标记 / 资料
  // ---------------------------------------------------------------------------

  /**
   * 发送戳一戳（send_poke / friend_poke / group_poke）。
   * - 带 group_id（或 group_poke）走群聊：user_id 必须是群成员（被戳者），
   *   target_id 缺省为 user_id，显式给出时也必须是群成员；
   * - 否则走私聊：user_id 必须是好友，target_id 缺省为 user_id；
   * - 发出 `notify/poke` 通知：user_id 固定为机器人自己，target_id 为被戳者，
   *   群聊带 group_id。friend_poke 显式带 group_id 时返回 100，group_poke 缺 group_id 返回 100。
   */
  private sendPokeAction(params: BackendActionParams, mode: 'auto' | 'friend' | 'group'): null {
    const now = Math.floor(Date.now() / 1000);
    const hasGroupField = params.group_id !== undefined && params.group_id !== null && params.group_id !== '';
    if (mode === 'friend' && hasGroupField) {
      throw ActionError.badRequest('friend_poke 不接受 group_id');
    }
    const optionalTarget = (): number | undefined => (
      params.target_id === undefined || params.target_id === null || params.target_id === ''
        ? undefined
        : requiredId(params.target_id, 'target_id')
    );
    if (mode === 'group' || hasGroupField) {
      const groupId = requiredId(params.group_id, 'group_id');
      const group = this.requireGroup(groupId);
      const userId = requiredId(params.user_id, 'user_id');
      if (!group.members.has(userId)) throw ActionError.notFound(`群 ${groupId} 不存在成员 ${userId}`);
      const targetId = optionalTarget() ?? userId;
      if (!group.members.has(targetId)) throw ActionError.notFound(`群 ${groupId} 不存在成员 ${targetId}`);
      this.emit({
        time: now,
        self_id: SELF_ID,
        post_type: 'notice',
        notice_type: 'notify',
        sub_type: 'poke',
        group_id: groupId,
        user_id: SELF_ID,
        target_id: targetId,
      });
      return null;
    }
    const userId = requiredId(params.user_id, 'user_id');
    if (!this.friends.has(userId)) throw ActionError.notFound(`用户 ${userId} 不是好友`);
    const targetId = optionalTarget() ?? userId;
    this.emit({
      time: now,
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      user_id: SELF_ID,
      target_id: targetId,
    });
    return null;
  }

  /**
   * 设置精华消息（set_essence_msg）：message_id 必须是已存的群消息；
   * 已是精华返回 100；成功记录快照并发 `essence/add` 通知（user_id 为原发送者）。
   * 返回 `{ result: 0, errMsg: '' }`。
   */
  private setEssenceMessage(params: BackendActionParams): { result: number; errMsg: string } {
    const messageId = requiredId(params.message_id, 'message_id');
    const record = this.messages.get(messageId);
    if (!record || record.message_type !== 'group' || record.group_id === undefined) {
      throw ActionError.notFound(`群消息 ${messageId} 不存在`);
    }
    if (this.essences.has(messageId)) throw ActionError.badRequest(`消息 ${messageId} 已经是精华消息`);
    const now = Math.floor(Date.now() / 1000);
    this.essences.set(messageId, this.essenceRecord(record.group_id, record, record.user_id, SELF_ID, now));
    this.emit({
      time: now,
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'essence',
      sub_type: 'add',
      group_id: record.group_id,
      user_id: record.user_id,
      sender_id: record.user_id,
      operator_id: SELF_ID,
      message_id: messageId,
    });
    return { result: 0, errMsg: '' };
  }

  /**
   * 移除精华消息（delete_essence_msg）：优先按 message_id，其次按
   * group_id + 可选 msg_seq / msg_random 定位；消息未存或不是精华均返回 1404。
   * 成功发 `essence/delete` 通知，返回 `{ result: 0, errMsg: '' }`。
   */
  private deleteEssenceMessage(params: BackendActionParams): { result: number; errMsg: string } {
    const messageId = optionalId(params.message_id, 'message_id');
    const groupId = optionalId(params.group_id, 'group_id');
    let target: StoredEssence | undefined;
    if (messageId !== undefined) {
      target = this.essences.get(messageId);
    } else if (groupId !== undefined) {
      this.requireGroup(groupId);
      const msgSeq = optionalId(params.msg_seq, 'msg_seq');
      const msgRandom = optionalId(params.msg_random, 'msg_random');
      for (const item of this.essences.values()) {
        if (item.group_id !== groupId) continue;
        if (msgSeq !== undefined && item.msg_seq !== msgSeq) continue;
        if (msgRandom !== undefined && item.msg_random !== msgRandom) continue;
        target = item;
        break;
      }
    } else {
      throw ActionError.badRequest('delete_essence_msg 需要 message_id 或 group_id');
    }
    if (!target) throw ActionError.notFound('精华消息不存在');
    this.essences.delete(target.message_id);
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: SELF_ID,
      post_type: 'notice',
      notice_type: 'essence',
      sub_type: 'delete',
      group_id: target.group_id,
      user_id: target.sender_id,
      sender_id: target.sender_id,
      operator_id: SELF_ID,
      message_id: target.message_id,
    });
    return { result: 0, errMsg: '' };
  }

  /**
   * 获取精华消息列表（get_essence_msg_list）：可选 group_id 过滤；
   * 按 operator_time、message_id 倒序返回（最新在前），content 为深拷贝。
   */
  private getEssenceMsgList(params: BackendActionParams): EssenceMessage[] {
    const groupId = optionalId(params.group_id, 'group_id');
    if (groupId !== undefined) this.requireGroup(groupId);
    return [...this.essences.values()]
      .filter(item => groupId === undefined || item.group_id === groupId)
      .sort((a, b) => b.operator_time - a.operator_time || b.message_id - a.message_id)
      .map(item => ({
        msg_seq: item.msg_seq,
        msg_random: item.msg_random,
        sender_id: item.sender_id,
        sender_nick: item.sender_nick,
        operator_id: item.operator_id,
        operator_nick: item.operator_nick,
        message_id: item.message_id,
        operator_time: item.operator_time,
        content: item.content.map(segment => ({ type: segment.type, data: { ...segment.data } })),
      }));
  }

  /**
   * 创建群文件目录（create_group_file_folder）：同名目录返回 100；
   * 返回 `{ result: { result: 0, errMsg: '' }, groupItem: [目录信息] }`。
   */
  private createGroupFileFolder(params: BackendActionParams): {
    result: { result: number; errMsg: string };
    groupItem: GroupFolder[];
  } {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const name = requiredString(params.name, 'name');
    let folders = this.groupFolders.get(groupId);
    if (!folders) {
      folders = new Map();
      this.groupFolders.set(groupId, folders);
    }
    for (const existing of folders.values()) {
      if (existing.folder_name === name) throw ActionError.badRequest(`群 ${groupId} 已存在同名文件夹：${name}`);
    }
    const now = Math.floor(Date.now() / 1000);
    const folder: GroupFolder = {
      folder_id: `mock-folder-${this.nextGroupFolderId++}`,
      folder_name: name,
      create_time: now,
      creator: SELF_ID,
      creator_name: this.selfProfile.nickname,
      total_file_count: 0,
    };
    folders.set(folder.folder_id, folder);
    return {
      result: { result: 0, errMsg: '' },
      groupItem: [{ ...folder }],
    };
  }

  /**
   * 删除群文件目录（delete_group_folder）：目录不存在返回 1404；
   * 目录内的文件一并删除。返回 `{ retCode: 0, retMsg: '', clientWording: '' }`。
   */
  private deleteGroupFolder(params: BackendActionParams): {
    retCode: number;
    retMsg: string;
    clientWording: string;
  } {
    const groupId = requiredId(params.group_id, 'group_id');
    this.requireGroup(groupId);
    const rawFolderId = params.folder_id ?? params.folder;
    if (typeof rawFolderId !== 'string' || rawFolderId.trim() === '') {
      throw ActionError.badRequest('folder_id 不能为空');
    }
    const folderId = rawFolderId.trim();
    const folders = this.groupFolders.get(groupId);
    if (!folders || !folders.delete(folderId)) {
      throw ActionError.notFound(`群文件夹 ${folderId} 不存在`);
    }
    const files = this.groupFiles.get(groupId);
    if (files) {
      for (const [fileId, file] of [...files.entries()]) {
        if (file.folder_id === folderId) files.delete(fileId);
      }
    }
    return { retCode: 0, retMsg: '', clientWording: '' };
  }

  /** 标记会话已读（mark_msg_as_read / mark_private_msg_as_read / mark_group_msg_as_read）。 */
  private markAsRead(params: BackendActionParams, scope: 'any' | 'private' | 'group'): null {
    const messageId = optionalId(params.message_id, 'message_id');
    if (messageId !== undefined) {
      const record = this.messages.get(messageId);
      if (!record) throw ActionError.notFound(`消息 ${messageId} 不存在`);
      if (scope === 'private') {
        if (record.message_type !== 'private') {
          throw ActionError.badRequest(`消息 ${messageId} 不是私聊消息`);
        }
        this.readMarkers.set(`private:${this.privatePeerOf(record)}`, messageId);
        return null;
      }
      if (scope === 'group') {
        if (record.message_type !== 'group' || record.group_id === undefined) {
          throw ActionError.badRequest(`消息 ${messageId} 不是群消息`);
        }
        this.readMarkers.set(`group:${record.group_id}`, messageId);
        return null;
      }
      if (record.message_type === 'group' && record.group_id !== undefined) {
        this.readMarkers.set(`group:${record.group_id}`, messageId);
      } else {
        this.readMarkers.set(`private:${this.privatePeerOf(record)}`, messageId);
      }
      return null;
    }
    const userId = optionalId(params.user_id, 'user_id');
    if (userId !== undefined && scope !== 'group') {
      if (!this.friends.has(userId)) throw ActionError.notFound(`私聊 ${userId} 不存在`);
      this.readMarkers.set(`private:${userId}`, this.latestPrivateMessageId(userId));
      return null;
    }
    const groupId = optionalId(params.group_id, 'group_id');
    if (groupId !== undefined && scope !== 'private') {
      this.requireGroup(groupId);
      this.readMarkers.set(`group:${groupId}`, this.latestGroupMessageId(groupId));
      return null;
    }
    if (scope === 'private') throw ActionError.badRequest('mark_private_msg_as_read 需要 message_id 或 user_id');
    if (scope === 'group') throw ActionError.badRequest('mark_group_msg_as_read 需要 message_id 或 group_id');
    throw ActionError.badRequest('mark_msg_as_read 需要 message_id、user_id 或 group_id');
  }

  /** 私聊记录的对端用户：机器人发出的消息看 target_id，收到的消息看 user_id。 */
  private privatePeerOf(record: StoredMessage): number {
    return record.target_id ?? record.user_id;
  }

  private latestPrivateMessageId(userId: number): number {
    let max = 0;
    for (const record of this.messages.values()) {
      if (record.message_type !== 'private') continue;
      if (this.privatePeerOf(record) === userId && record.id > max) max = record.id;
    }
    return max;
  }

  private latestGroupMessageId(groupId: number): number {
    let max = 0;
    for (const record of this.messages.values()) {
      if (record.message_type !== 'group' || record.group_id !== groupId) continue;
      if (record.id > max) max = record.id;
    }
    return max;
  }

  /** 设置好友备注（set_friend_remark）：非好友 1404，remark 必须是字符串。 */
  private setFriendRemark(params: BackendActionParams): null {
    const userId = requiredId(params.user_id, 'user_id');
    const friend = this.friends.get(userId);
    if (!friend) throw ActionError.notFound(`用户 ${userId} 不是好友`);
    if (typeof params.remark !== 'string') throw ActionError.badRequest('remark 必须是字符串');
    friend.remark = params.remark.trim();
    return null;
  }

  /** 设置群备注（set_group_remark）：群不存在 1404，remark 必须是字符串。 */
  private setGroupRemark(params: BackendActionParams): null {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    if (typeof params.remark !== 'string') throw ActionError.badRequest('remark 必须是字符串');
    group.remark = params.remark.trim();
    return null;
  }

  /** 设置群头像（set_group_portrait）：file 不能为空，返回 `{ result: 0, errMsg: '' }`。 */
  private setGroupPortrait(params: BackendActionParams): { result: number; errMsg: string } {
    const groupId = requiredId(params.group_id, 'group_id');
    const group = this.requireGroup(groupId);
    group.portrait = requiredString(params.file, 'file');
    return { result: 0, errMsg: '' };
  }

  /**
   * 设置机器人资料（set_qq_profile）：nickname 必填；personal_note 可选字符串；
   * sex 可选 0/1/2。同步各群内机器人成员的昵称与空名片。
   * 返回 NapCat 形状 `{ result: 0, errMsg: '' }`。
   */
  private setQqProfile(params: BackendActionParams): { result: number; errMsg: string } {
    const nickname = requiredString(params.nickname, 'nickname');
    let personalNote = this.selfProfile.personal_note;
    if (params.personal_note !== undefined && params.personal_note !== null) {
      if (typeof params.personal_note !== 'string') throw ActionError.badRequest('personal_note 必须是字符串');
      personalNote = params.personal_note;
    }
    let sex = this.selfProfile.sex;
    if (params.sex !== undefined && params.sex !== null && params.sex !== '') {
      const parsed = Number(params.sex);
      if (parsed !== 0 && parsed !== 1 && parsed !== 2) throw ActionError.badRequest('sex 必须是 0、1 或 2');
      sex = parsed;
    }
    const oldNickname = this.selfProfile.nickname;
    this.selfProfile.nickname = nickname;
    this.selfProfile.personal_note = personalNote;
    this.selfProfile.sex = sex;
    for (const group of this.groups.values()) {
      const self = group.members.get(SELF_ID);
      if (!self) continue;
      self.nickname = nickname;
      if (self.card === '' || self.card === oldNickname) self.card = nickname;
    }
    return { result: 0, errMsg: '' };
  }

  /** 设置机器人头像（set_qq_avatar）：file 不能为空。 */
  private setQqAvatar(params: BackendActionParams): null {
    this.selfProfile.avatar = requiredString(params.file, 'file');
    return null;
  }

  /** 由待处理请求生成 NapCat GroupSystemMessage 条目。 */
  private groupSystemItem(item: PendingGroupRequest, checked: boolean): GroupSystemMessage {
    const nickname = this.lookupNickname(item.user_id) ?? `mock-user-${item.user_id}`;
    return {
      request_id: requestIdFromFlag(item.flag),
      invitor_uin: item.user_id,
      invitor_nick: nickname,
      group_id: item.group_id,
      message: item.comment,
      group_name: this.groups.get(item.group_id)?.name ?? '',
      checked,
      actor: checked ? SELF_ID : 0,
      requester_nick: nickname,
    };
  }

  /**
   * 获取群系统消息（get_group_system_msg，NapCat 扩展）：
   * invited_requests 为待处理邀请；InvitedRequest 为同内容的兼容字段；
   * join_requests 为待处理加群申请（含曾被拒绝、在忽略列表里的 checked: true 项）。
   * count 为正整数条数上限（默认 50），分别截断各列表。
   */
  private getGroupSystemMsg(params: BackendActionParams): {
    invited_requests: GroupSystemMessage[];
    InvitedRequest: GroupSystemMessage[];
    join_requests: GroupSystemMessage[];
  } {
    const count = positiveInt(params.count) ?? 50;
    const invites = [...this.pendingGroupRequests.values()]
      .filter(item => item.sub_type === 'invite')
      .slice(0, count)
      .map(item => this.groupSystemItem(item, false));
    const joins = [...this.pendingGroupRequests.values()]
      .filter(item => item.sub_type === 'add')
      .map(item => this.groupSystemItem(item, false));
    for (const item of this.ignoredGroupRequests.values()) {
      if (item.sub_type === 'add') joins.push(this.groupSystemItem(item, true));
    }
    return {
      invited_requests: invites,
      InvitedRequest: invites.map(item => ({ ...item })),
      join_requests: joins.slice(0, count),
    };
  }

  /**
   * 获取被忽略（已拒绝）的加群申请（get_group_ignore_add_request）：
   * checked 固定为 true、actor 为机器人自己；可按 group_id 过滤，count 默认 50。
   */
  private getGroupIgnoreAddRequest(params: BackendActionParams): GroupSystemMessage[] {
    const count = positiveInt(params.count) ?? 50;
    const groupId = optionalId(params.group_id, 'group_id');
    return [...this.ignoredGroupRequests.values()]
      .filter(item => item.sub_type === 'add' && (groupId === undefined || item.group_id === groupId))
      .slice(0, count)
      .map(item => this.groupSystemItem(item, true));
  }

  // ---------------------------------------------------------------------------
  // 缓存清理与重启
  // ---------------------------------------------------------------------------

  /**
   * 清空消息、合并转发、媒体索引、表情回应以及由消息派生的荣誉计数；
   * 保留好友、群、成员、待处理请求、群文件、已收到的赞、精华消息快照、
   * 已读标记与机器人资料。
   * 自增 ID（消息 / 合并转发 / 节点 / 群文件 / 群文件夹）保持单调不回退。
   */
  private cleanCache(): null {
    this.messages.clear();
    this.forwards.clear();
    this.forwardNodeRefs.clear();
    this.mediaIndex.clear();
    this.emojiLikes.clear();
    for (const group of this.groups.values()) {
      for (const member of group.members.values()) member.message_count = 0;
    }
    return null;
  }

  /**
   * 由一条已存群消息构造精华消息快照（content 为消息段深拷贝）。
   * msg_random 取 `1_000_000 + message_id` 以保证稳定且不重复。
   */
  private essenceRecord(
    groupId: number,
    record: StoredMessage,
    senderId: number,
    operatorId: number,
    now: number,
  ): StoredEssence {
    return {
      group_id: groupId,
      message_id: record.id,
      msg_seq: record.id,
      msg_random: 1_000_000 + record.id,
      sender_id: senderId,
      sender_nick: senderId === record.user_id
        ? record.sender.nickname
        : (this.lookupNickname(senderId) ?? record.sender.nickname),
      operator_id: operatorId,
      operator_nick: operatorId === SELF_ID
        ? this.selfProfile.nickname
        : (this.lookupNickname(operatorId) ?? String(operatorId)),
      operator_time: now,
      content: record.message.map(segment => ({ type: segment.type, data: { ...segment.data } })),
    };
  }

  /**
   * 直接通过 mock `call()` 执行 set_restart：校验 delay（秒，默认 0，
   * 与 core 一致限制在 0~300），调用 `restartHandler`（缺省空操作）并返回 null。
   */
  private setRestart(params: BackendActionParams): null {
    const rawDelay = params.delay;
    let delay: number;
    if (rawDelay === undefined || rawDelay === null || rawDelay === '') {
      delay = 0;
    } else {
      delay = Number(rawDelay);
      if (!Number.isFinite(delay) || delay < 0 || delay > 300) {
        throw ActionError.badRequest('delay 必须是 0 到 300 之间的秒数');
      }
    }
    this.restartHandler?.(delay);
    return null;
  }

  // ---------------------------------------------------------------------------
  // 内部辅助
  // ---------------------------------------------------------------------------

  private createMessage(input: {
    message_type: 'private' | 'group';
    user_id: number;
    group_id?: number;
    target_id?: number;
    sender: Sender;
    message: MessageSegment[];
    post_type: 'message' | 'message_sent';
    sub_type?: 'friend' | 'normal' | 'anonymous';
    anonymous?: { id: number; name: string; flag: string };
  }): StoredMessage {
    const record: StoredMessage = {
      id: this.nextMessageId++,
      message_type: input.message_type,
      user_id: input.user_id,
      group_id: input.group_id,
      target_id: input.target_id,
      sender: input.sender,
      message: input.message.map(segment => ({ type: segment.type, data: { ...segment.data } })),
      raw_message: toCQCode(input.message),
      time: Math.floor(Date.now() / 1000),
      post_type: input.post_type,
      sub_type: input.sub_type ?? (input.message_type === 'group' ? 'normal' : 'friend'),
      anonymous: input.anonymous,
      recalled: false,
    };
    this.messages.set(record.id, record);
    this.indexMedia(record.message);
    // 群发言按发送者累计，供 get_group_honor_info 使用（包含模拟消息与机器人自己发出的消息）。
    if (record.message_type === 'group' && record.group_id !== undefined) {
      const group = this.groups.get(record.group_id);
      const member = group?.members.get(record.sender.user_id);
      if (member) member.message_count += 1;
    }
    return record;
  }

  /** 把消息里的 image / record 段登记进媒体索引（file / url / 文件名 / file_id 均可查询）。 */
  private indexMedia(message: MessageSegment[]): void {
    for (const segment of message) {
      if (segment.type !== 'image' && segment.type !== 'record') continue;
      const data = segment.data ?? {};
      const rawFile = firstNonEmptyString([data.file, data.file_id, data.url]);
      if (rawFile === undefined) continue;
      const url = firstNonEmptyString([data.url]);
      const rawSize = data.file_size;
      const fileSize = typeof rawSize === 'number' || typeof rawSize === 'string' ? rawSize : undefined;
      const fileName = firstNonEmptyString([data.file_name, data.name]);
      const entry: IndexedMedia = {
        kind: segment.type,
        file: rawFile,
        ...(url === undefined ? {} : { url }),
        ...(fileSize === undefined ? {} : { file_size: fileSize }),
        ...(fileName === undefined ? {} : { file_name: fileName }),
        segment: { type: segment.type, data: { ...data } },
      };
      const keys = new Set<string>([rawFile]);
      if (url !== undefined) keys.add(url);
      for (const alias of [data.file_id, data.file_unique]) {
        const aliasText = firstNonEmptyString([alias]);
        if (aliasText !== undefined) keys.add(aliasText);
      }
      const name = fileNameOf(rawFile);
      if (name !== undefined) keys.add(name);
      for (const key of keys) this.mediaIndex.set(key, entry);
    }
  }

  private messageEvent(record: StoredMessage): OneBotEvent {
    return {
      time: record.time,
      self_id: SELF_ID,
      post_type: record.post_type,
      message_type: record.message_type,
      sub_type: record.sub_type,
      message_id: record.id,
      user_id: record.sender.user_id,
      message: record.message,
      raw_message: record.raw_message,
      font: 0,
      sender: record.sender,
      ...(record.anonymous === undefined ? {} : { anonymous: record.anonymous }),
      ...(record.group_id === undefined ? {} : { group_id: record.group_id }),
      ...(record.target_id === undefined ? {} : { target_id: record.target_id }),
    };
  }

  private emit(event: OneBotEvent | MockExtraNotice): void {
    for (const listener of this.listeners) {
      try {
        // MockExtraNotice 是 core NoticeEvent 暂未收录的 NapCat 扩展通知，
        // 监听方（bot / transport）按普通事件对象处理。
        listener(event as OneBotEvent);
      } catch {
        // 一个消费者失败不能影响其他消费者。
      }
    }
  }

  private selfSender(group?: MockGroup): Sender {
    const member = group?.members.get(SELF_ID);
    return {
      user_id: SELF_ID,
      nickname: member?.nickname ?? this.selfProfile.nickname,
      card: member?.card ?? '',
      role: member?.role ?? 'owner',
    };
  }

  private groupInfo(group: MockGroup): GroupInfo {
    return {
      group_id: group.group_id,
      group_name: group.name,
      member_count: group.members.size,
      max_member_count: group.max_member_count,
      owner_id: group.owner_id,
      group_remark: group.remark ?? '',
    };
  }

  private memberInfo(group: MockGroup, member: MockMember): GroupMemberInfo {
    return {
      group_id: group.group_id,
      user_id: member.user_id,
      nickname: member.nickname,
      card: member.card,
      role: member.role,
      join_time: member.join_time,
      last_sent_time: member.last_sent_time,
      title: member.title ?? '',
      level: '1',
      unfriendly: false,
      card_changeable: member.role !== 'owner',
    };
  }

  private lookupNickname(userId: number): string | undefined {
    const friend = this.friends.get(userId);
    if (friend) return friend.nickname;
    for (const group of this.groups.values()) {
      const member = group.members.get(userId);
      if (member) return member.card || member.nickname;
    }
    return undefined;
  }

  /** 若用户不在群里则按已有好友/成员昵称补一个普通成员；已存在则原样返回。 */
  private addBasicMember(group: MockGroup, userId: number): MockMember {
    const existing = group.members.get(userId);
    if (existing) return existing;
    const now = Math.floor(Date.now() / 1000);
    const member: MockMember = {
      user_id: userId,
      nickname: this.lookupNickname(userId) ?? `mock-user-${userId}`,
      card: '',
      role: 'member',
      join_time: now,
      last_sent_time: now,
      message_count: 0,
    };
    group.members.set(userId, member);
    return member;
  }

  private findMember(userId: number): { group: MockGroup; member: MockMember } | null {
    for (const group of this.groups.values()) {
      const member = group.members.get(userId);
      if (member) return { group, member };
    }
    return null;
  }

  private requireGroup(groupId: number): MockGroup {
    const group = this.groups.get(groupId);
    if (!group) throw ActionError.notFound(`群 ${groupId} 不存在`);
    return group;
  }

  private seed(): void {
    const friend = (user_id: number, nickname: string, remark = '', sex: 'male' | 'female' | 'unknown' = 'unknown'): MockFriend => ({
      user_id,
      nickname,
      remark,
      sex,
      age: user_id % 30,
    });
    this.friends.set(20001, friend(20001, '小梦', '梦梦', 'female'));
    this.friends.set(20002, friend(20002, '阿岚', '', 'male'));
    this.friends.set(20003, friend(20003, '夜航船', '', 'unknown'));

    const member = (user_id: number, nickname: string, role: Role, card = ''): MockMember => ({
      user_id,
      nickname,
      card,
      role,
      join_time: 1_700_000_000,
      last_sent_time: 1_700_000_000,
      message_count: 0,
    });

    const devGroup: MockGroup = {
      group_id: 30001,
      name: '影梦开发组',
      owner_id: SELF_ID,
      whole_ban: false,
      max_member_count: 200,
      anonymous_enabled: true,
      anonymous_bans: new Map(),
      remark: '',
      members: new Map([
        [SELF_ID, member(SELF_ID, '影梦', 'owner', '影梦')],
        [20001, member(20001, '小梦', 'admin', '梦梦')],
        [20002, member(20002, '阿岚', 'member')],
        [20003, member(20003, '夜航船', 'member')],
        [30004, member(30004, '纸鸢', 'member')],
      ]),
    };
    this.groups.set(devGroup.group_id, devGroup);

    const nightGroup: MockGroup = {
      group_id: 30002,
      name: '夜航船',
      owner_id: 20002,
      whole_ban: false,
      max_member_count: 500,
      anonymous_enabled: false,
      anonymous_bans: new Map(),
      remark: '',
      members: new Map([
        [20002, member(20002, '阿岚', 'owner')],
        [20003, member(20003, '夜航船', 'admin')],
        [20001, member(20001, '小梦', 'member')],
        [SELF_ID, member(SELF_ID, '影梦', 'member')],
      ]),
    };
    this.groups.set(nightGroup.group_id, nightGroup);
  }
}

function cloneForwardNode(node: ForwardNode): ForwardNode {
  return {
    sender: { ...node.sender },
    time: node.time,
    message: node.message.map(segment => ({ type: segment.type, data: { ...segment.data } })),
    raw_message: node.raw_message,
    message_id: node.message_id,
  };
}

function forwardIdOfMessage(record: StoredMessage): string | null {
  for (const segment of record.message) {
    if (segment.type !== 'forward') continue;
    const raw = segment.data.id ?? segment.data.res_id;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') return String(raw).trim();
  }
  return null;
}

function publicGroupFile(file: MockGroupFile): GroupFile {
  return {
    file_id: file.file_id,
    file_name: file.file_name,
    busid: file.busid,
    file_size: file.file_size,
    upload_time: file.upload_time,
    dead_time: file.dead_time,
    modify_time: file.modify_time,
    download_times: file.download_times,
    uploader: file.uploader,
    uploader_name: file.uploader_name,
  };
}

function requiredId(value: unknown, name: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw ActionError.badRequest(`${name} 必须是正整数`);
  }
  return Math.trunc(num);
}

function nonNegativeInt(value: unknown, name: string): number {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') {
    throw ActionError.badRequest(`${name} 必须是非负整数`);
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw ActionError.badRequest(`${name} 必须是非负整数`);
  }
  return Math.trunc(num);
}

function optionalId(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requiredId(value, name);
}

function requiredString(value: unknown, name: string): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw ActionError.badRequest(`${name} 不能为空`);
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw ActionError.badRequest('可选参数必须是字符串或数字');
}

function requiredMessage(params: BackendActionParams): MessageSegment[] {
  const message = normalizeMessage(
    params.message as string | MessageSegment[] | undefined,
    Boolean(params.auto_escape),
  );
  if (message.length === 0) throw ActionError.badRequest('message 不能为空');
  return message;
}

function requiredFileRef(params: BackendActionParams): string {
  const raw = params.file ?? params.file_id;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw === 'string' && raw.trim() !== '') return raw;
  throw ActionError.badRequest('file 不能为空');
}

function requiredEmojiId(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  throw ActionError.badRequest('emoji_id 不能为空');
}

function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return undefined;
}

function requiredBoolean(value: unknown, name: string): boolean {
  const parsed = parseBoolean(value);
  if (parsed === undefined) throw ActionError.badRequest(`${name} 必须是布尔值`);
  return parsed;
}

/** 缺省时取默认值的布尔参数（NapCat 的 approve 缺省为 true）。 */
function booleanOrDefault(value: unknown, fallback: boolean, name: string): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = parseBoolean(value);
  if (parsed === undefined) throw ActionError.badRequest(`${name} 必须是布尔值`);
  return parsed;
}

function positiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.trunc(num);
}

function firstNonEmptyString(values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/** 从 `anonymous_flag` / `anonymous`（字符串或 {flag}）中取出匿名身份 flag。 */
function anonymousFlagOf(source: Record<string, unknown>): string {
  for (const candidate of [source.anonymous_flag, source.anonymous]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      const flag = (candidate as Record<string, unknown>).flag;
      if (typeof flag === 'string' && flag.trim() !== '') return flag.trim();
    }
  }
  return '';
}

function resolveRecordFormat(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'mp3';
  if (typeof value !== 'string') throw ActionError.badRequest('out_format 必须是字符串');
  const format = value.trim().toLowerCase();
  if (!(RECORD_FORMATS as readonly string[]).includes(format)) {
    throw ActionError.badRequest(`不支持的音频格式：${value}`);
  }
  return format;
}

/** 由请求 flag 推导 NapCat GroupSystemMessage.request_id：优先末尾数字，否则做稳定哈希。 */
function requestIdFromFlag(flag: string): number {
  const match = /(\d+)$/.exec(flag);
  if (match) {
    const num = Number(match[1]);
    if (Number.isSafeInteger(num)) return num;
  }
  let hash = 0;
  for (let i = 0; i < flag.length; i += 1) {
    hash = (hash * 31 + flag.charCodeAt(i)) % 2_147_483_647;
  }
  return hash;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isExistingAbsoluteFile(file: string): boolean {
  if (!path.isAbsolute(file)) return false;
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function fileNameOf(ref: string): string | undefined {
  const clean = ref.split(/[?#]/)[0] ?? '';
  const parts = clean.split(/[\\/]/);
  const name = parts[parts.length - 1];
  return name !== undefined && name.trim() !== '' ? name : undefined;
}
