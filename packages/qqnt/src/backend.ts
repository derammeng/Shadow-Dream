import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  ActionError,
  MessageIdRegistry,
  normalizeMessage,
  type Backend,
  type BackendActionContext,
  type BackendActionParams,
  type Capability,
  type FriendInfo,
  type Logger,
  type MessageSegment,
  type OneBotEvent,
  type SelfInfo,
} from '@shadowdream/core';
import {
  friendToInfo,
  groupToInfo,
  memberToInfo,
  messageToElements,
  rawToEvent,
  rawToMessageInfo,
  type ConvertContext,
  type GroupLike,
  type MediaHooks,
  type MemberLike,
  type RawMessage,
} from './convert.js';
import { decodeProto, encodeOidbEnvelope, pBytes, pInt32, pUint, pb, protoBytes, protoString, protoUint } from './oidb.js';
import type { DecodedField } from './oidb.js';
import {
  cleanupFallbackMedia,
  createVideoThumbnail,
  detectImage,
  detectVideo,
  loadMediaBytes,
  md5Hex,
  mediaFallbackPath,
  toSilk,
  writeMediaFile,
} from './media.js';

interface QqntBackendOptions {
  session: any;
  wrapper: any;
  selfId: number;
  selfUid: string;
  selfNick: string;
  logger: Logger;
}

interface MessagePeer {
  chatType: number;
  peerUid: string;
  guildId: string;
}

interface PendingSend {
  resolve: (raw: RawMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * QQNT 后端。它只使用 QQ 自己已经建立好的 session，
 * 不碰登录密钥，也不做协议重放。
 */
export class QqntBackend implements Backend {
  readonly name = 'qqnt';
  readonly version = '0.5.0';
  readonly selfId: number;
  readonly capabilities: ReadonlySet<Capability> = new Set<Capability>([
    'text',
    'face',
    'image',
    'record',
    'video',
    'file',
    'at',
    'reply',
    'group_admin',
  ]);
  readonly supportedActions = [
    'send_private_msg',
    'send_group_msg',
    'send_msg',
    'delete_msg',
    'get_msg',
    'get_group_list',
    'get_group_info',
    'get_group_member_list',
    'get_group_member_info',
    'get_friend_list',
    'get_stranger_info',
    'get_group_msg_history',
    'get_friend_msg_history',
    'set_group_ban',
    'set_group_whole_ban',
    'set_group_kick',
    'set_group_admin',
    'set_group_card',
    'set_group_name',
    'get_group_at_all_remain',
    'get_group_file_system_info',
    'get_group_root_files',
    'get_group_files_by_folder',
    'get_group_honor_info',
    'get_forward_msg',
    'get_group_add_request',
    'get_friend_add_request',
    'get_unidirectional_friend_list',
    'get_emoji_likes',
    'get_online_clients',
    'get_guild_service_profile',
    'get_guild_list',
    'set_group_leave',
    // 0.4.0 补齐的 OneBot 11 接口
    'send_like',
    'send_poke',
    'friend_poke',
    'group_poke',
    'set_group_special_title',
    'set_group_anonymous',
    'set_friend_add_request',
    'set_group_add_request',
    'set_msg_emoji_like',
    'mark_msg_as_read',
    'mark_private_msg_as_read',
    'mark_group_msg_as_read',
    'send_forward_msg',
    'send_group_forward_msg',
    'send_private_forward_msg',
    'clean_cache',
    'upload_group_file',
    'delete_group_file',
    'create_group_file_folder',
    'delete_group_folder',
    'get_group_file_url',
    'get_group_ignore_add_request',
    'get_group_system_msg',
    'set_group_portrait',
    'set_group_remark',
    'set_friend_remark',
    'get_image',
    'get_record',
  ];

  private readonly session: any;
  private readonly wrapper: any;
  private readonly logger: Logger;
  private readonly selfUid: string;
  private readonly selfNick: string;

  private readonly ids = new MessageIdRegistry();
  private readonly messages = new Map<number, RawMessage>();
  private readonly messageOrder: number[] = [];
  private readonly messagePeers = new Map<number, MessagePeer>();
  private readonly byMsgId = new Map<string, RawMessage>();
  private readonly bySeq = new Map<string, RawMessage>();
  private readonly seen = new Set<string>();
  private readonly recalled = new Set<string>();
  private readonly listeners = new Set<(event: OneBotEvent) => void>();

  private readonly groups = new Map<number, GroupLike>();
  private readonly members = new Map<number, Map<string, MemberLike>>();
  private readonly friends = new Map<number, FriendInfo>();
  private readonly uidToUin = new Map<string, number>();
  private readonly uinToUid = new Map<number, string>();

  private groupWaiters: Array<() => void> = [];
  private memberWaiters = new Map<number, Array<() => void>>();
  private pendingSends = new Map<string, PendingSend>();
  private readonly messageWaiters = new Set<{ predicate: (raw: RawMessage) => boolean; resolve: (raw: RawMessage) => void }>();
  private msgListenerId: number | undefined;
  private groupListenerId: number | undefined;
  private buddyListenerId: number | undefined;
  private readonly pendingFriendRequests = new Map<string, any>();
  private readonly pendingGroupRequests = new Map<string, any>();
  private readonly pendingGroupInvites = new Map<string, any>();
  private readonly groupFileWaiters = new Map<string, { items: any[]; resolve: (items: any[]) => void; timer: NodeJS.Timeout }>();
  private readonly cloudSpace = new Map<number, { used: number; total: number }>();
  private onlineClients: any[] = [];
  private started = false;

  constructor(options: QqntBackendOptions) {
    this.session = options.session;
    this.wrapper = options.wrapper;
    this.selfId = options.selfId;
    this.selfUid = options.selfUid;
    this.selfNick = options.selfNick;
    this.logger = options.logger.child('backend');
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.logger.debug('backend.start: 注册 listener');
    this.installListeners();
    this.logger.debug('backend.start: 拉取群 / 好友列表');
    await this.bootstrap();
    this.logger.debug('backend.start: bootstrap 完成');
    // 临时目录里的媒体只是兜底，启动时清掉一天前的残留。
    void cleanupFallbackMedia().catch(() => undefined);
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const pending of this.pendingSends.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('backend stopped'));
    }
    this.pendingSends.clear();
    try {
      if (this.msgListenerId !== undefined) {
        this.msgService()?.removeKernelMsgListener?.(this.msgListenerId);
      }
      if (this.groupListenerId !== undefined) {
        this.groupService()?.removeKernelGroupListener?.(this.groupListenerId);
      }
      if (this.buddyListenerId !== undefined) {
        this.buddyService()?.removeKernelBuddyListener?.(this.buddyListenerId);
      }
    } catch (error) {
      this.logger.debug(`移除 listener 失败：${(error as Error).message}`);
    }
    this.listeners.clear();
  }

  onEvent(listener: (event: OneBotEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSelfInfo(): SelfInfo {
    return { user_id: this.selfId, nickname: this.selfNick, online: true };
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

  async call(
    action: string,
    params: BackendActionParams,
    _context: BackendActionContext,
  ): Promise<unknown> {
    switch (action) {
      case 'send_private_msg':
        return this.send('private', params);
      case 'send_group_msg':
        return this.send('group', params);
      case 'send_msg':
        return this.send(
          params.group_id !== undefined || params.message_type === 'group' ? 'group' : 'private',
          params,
        );
      case 'delete_msg':
        return this.deleteMessage(params);
      case 'get_msg':
        return this.getMessage(params);
      case 'get_group_list':
        await this.refreshGroups();
        return [...this.groups.values()].map(groupToInfo);
      case 'get_group_info': {
        const group = await this.requireGroup(params.group_id);
        return groupToInfo(group);
      }
      case 'get_group_member_list': {
        const groupId = requiredId(params.group_id, 'group_id');
        await this.loadMembers(groupId);
        return [...(this.members.get(groupId)?.values() ?? [])]
          .map(member => memberToInfo(groupId, member));
      }
      case 'get_group_member_info': {
        const groupId = requiredId(params.group_id, 'group_id');
        const userId = requiredId(params.user_id, 'user_id');
        await this.loadMembers(groupId);
        const member = this.findMember(groupId, userId);
        if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
        return memberToInfo(groupId, member);
      }
      case 'get_friend_list':
        await this.loadFriends();
        return [...this.friends.values()];
      case 'get_stranger_info':
        return this.getStrangerInfo(params);
      case 'get_group_msg_history':
        return this.getHistory(params, 'group');
      case 'get_friend_msg_history':
        return this.getHistory(params, 'private');
      case 'set_group_ban':
        return this.setGroupBan(params);
      case 'set_group_whole_ban':
        return this.setGroupWholeBan(params);
      case 'set_group_kick':
        return this.kickMember(params);
      case 'set_group_admin':
        return this.setGroupAdmin(params);
      case 'set_group_card':
        return this.setGroupCard(params);
      case 'set_group_name':
        return this.setGroupName(params);
      case 'get_group_at_all_remain':
        return this.getGroupAtAllRemain(params);
      case 'get_group_file_system_info':
        return this.getGroupFileSystemInfo();
      case 'get_group_root_files':
        return this.listGroupFiles(params, false);
      case 'get_group_files_by_folder':
        return this.listGroupFiles(params, true);
      case 'get_group_honor_info': {
        const groupId = requiredId(params.group_id, 'group_id');
        return {
          group_id: groupId,
          talkative_list: [],
          performer_list: [],
          legend_list: [],
          emotion_list: [],
        };
      }
      case 'get_forward_msg':
        return this.getForwardMsg(params);
      case 'get_unidirectional_friend_list':
        return [];
      case 'get_online_clients':
        return { clients: this.onlineClients };
      case 'get_guild_service_profile':
        return {};
      case 'get_guild_list':
        return [];
      case 'set_group_leave':
        return this.leaveGroup(params);
      case 'send_like':
        return this.sendLike(params);
      case 'send_poke':
      case 'friend_poke':
      case 'group_poke':
        return this.sendPoke(action, params);
      case 'set_group_special_title':
        return this.setGroupSpecialTitle(params);
      case 'set_group_anonymous':
        return this.setGroupAnonymous(params);
      case 'set_group_anonymous_ban':
        throw ActionError.unsupported('QQNT 插件不支持 set_group_anonymous_ban：当前 QQNT wrapper 没有可用的匿名成员标识/禁言通道');
      case 'set_friend_add_request':
        return this.setFriendAddRequest(params);
      case 'set_group_add_request':
        return this.setGroupAddRequest(params);
      case 'get_group_add_request':
        return this.getGroupAddRequests(params);
      case 'get_friend_add_request':
        return this.getFriendAddRequests();
      case 'get_group_ignore_add_request':
        return this.getGroupIgnoreRequests();
      case 'set_msg_emoji_like':
        return this.setMsgEmojiLike(params);
      case 'get_emoji_likes':
        return this.getEmojiLikes(params);
      case 'mark_msg_as_read':
      case 'mark_private_msg_as_read':
      case 'mark_group_msg_as_read':
        return this.markAsRead(params);
      case 'send_forward_msg':
      case 'send_group_forward_msg':
      case 'send_private_forward_msg':
        return this.sendForward(action, params);
      case 'clean_cache':
        return this.cleanCache();
      case 'upload_group_file':
        return this.uploadGroupFile(params);
      case 'delete_group_file':
        return this.deleteGroupFile(params);
      case 'create_group_file_folder':
        return this.createGroupFolder(params);
      case 'delete_group_folder':
        return this.deleteGroupFolder(params);
      case 'get_group_file_url':
        return this.getGroupFileUrl(params);
      case 'set_group_portrait':
        return this.setGroupPortrait(params);
      case 'set_group_remark':
        return this.setGroupRemark(params);
      case 'set_friend_remark':
        return this.setFriendRemark(params);
      case 'get_group_system_msg':
        return this.getGroupSystemMsg();
      case 'get_image':
      case 'get_record':
        return this.getImageOrRecord(action, params);
      default:
        throw ActionError.unsupported(`QQNT 插件暂不支持 action：${action}`);
    }
  }

  /** 收到 QQNT 推送的原始消息。 */
  onRawMessages(messages: RawMessage[]): void {
    for (const raw of messages ?? []) {
      if (!raw?.msgId) continue;
      if (this.seen.has(raw.msgId)) continue;
      this.seen.add(raw.msgId);
      if (this.seen.size > 4000) this.seen.clear();

      // 自己发的消息由 send() 统一产生 message_sent，避免重复。
      if (this.selfUid && raw.senderUid === this.selfUid) continue;

      // 灰条（拍一拍/头衔/禁言/改名/撤回等）不是普通消息段，统一在灰条解析里转成通知。
      if (this.handleRawGrayTips(raw)) continue;

      // 群文件的 fileElement、群名片变更（sendMemberName 与缓存不一致）额外补通知。
      try {
        this.emitGroupMessageNotices(raw);
      } catch (error) {
        this.logger.debug(`群消息附加通知解析失败：${(error as Error).message}`);
      }

      // QQ 的群列表经常在登录后很久才推送；先从群消息里补一个最小群缓存，
      // 这样 get_group_list 和群操作不会在刚登录时误报“群不存在”。
      if (raw.chatType === 2 && raw.peerUid) {
        const groupId = Number(raw.peerUid);
        if (groupId && !this.groups.has(groupId)) {
          this.groups.set(groupId, { groupCode: String(raw.peerUid), groupName: '' } as GroupLike);
        }
      }

      this.register(raw);
      try {
        this.emit(rawToEvent(raw, this.context()));
      } catch (error) {
        this.logger.warn(`消息转换失败 ${raw.msgId}：${(error as Error).message}`);
      }
    }
  }

  /** 普通群消息里顺带可观测到的通知：group_upload（fileElement）与 group_card（sendMemberName 变化）。 */
  private emitGroupMessageNotices(raw: RawMessage): void {
    if (raw.chatType !== 2) return;
    const groupId = Number(raw.peerUid) || 0;
    if (!groupId) return;
    const now = Math.floor(Date.now() / 1000);
    const userId = Number(raw.senderUin) || this.resolveUin(raw.senderUid) || 0;
    for (const el of raw.elements ?? []) {
      const file: any = (el as any)?.fileElement;
      if ((el as any)?.elementType !== 3 || !file) continue;
      this.emit({
        time: now,
        self_id: this.selfId,
        post_type: 'notice',
        notice_type: 'group_upload',
        group_id: groupId,
        user_id: userId,
        file: {
          id: String(file.fileUuid || file.fileId || ''),
          name: String(file.fileName ?? ''),
          size: Number(file.fileSize ?? 0),
          busid: Number(file.fileBizId ?? 0),
        },
      } as unknown as OneBotEvent);
    }
    // 群名片变更探测：缓存里有该成员且 sendMemberName 与缓存不同才上报，
    // 避免成员缓存尚未加载时把每条消息都误报成改名片。
    if (userId && raw.sendMemberName) {
      const member = this.members.get(groupId)?.get(raw.senderUid);
      if (member) {
        const oldCard = String(member.cardName ?? '');
        const newCard = String(raw.sendMemberName);
        if (oldCard !== newCard) {
          member.cardName = newCard;
          this.emit({
            time: now,
            self_id: this.selfId,
            post_type: 'notice',
            notice_type: 'group_card',
            group_id: groupId,
            user_id: userId,
            card_new: newCard,
            card_old: oldCard,
          } as unknown as OneBotEvent);
        }
      }
    }
  }

  onMsgInfoListUpdate(messages: RawMessage[]): void {
    for (const raw of messages ?? []) {
      if (!raw) continue;
      for (const waiter of Array.from(this.messageWaiters)) {
        if (!waiter.predicate(raw)) continue;
        this.messageWaiters.delete(waiter);
        waiter.resolve(raw);
      }
      if (raw.guildId && this.pendingSends.has(raw.guildId)) {
        const pending = this.pendingSends.get(raw.guildId);
        if (pending) {
          // NapCat 同样以 sendStatus===2(SUCCESS) 作为发送完成依据；此时 raw 才带完整 peerUid/msgSeq/elements。
          const statusValue: unknown = raw.sendStatus;
          const sendStatus = Number(statusValue);
          const hasStatus = statusValue !== undefined && statusValue !== null && statusValue !== '' && Number.isFinite(sendStatus);
          const completeWithoutStatus = !hasStatus && Boolean(raw.msgId) && Boolean(raw.peerUid) && Array.isArray(raw.elements) && raw.elements.length > 0;
          if (sendStatus === 0) {
            this.pendingSends.delete(raw.guildId);
            clearTimeout(pending.timer);
            pending.reject(new Error('QQ 返回发送失败（sendStatus=0）'));
          } else if (sendStatus === 2 || sendStatus === 3 || completeWithoutStatus) {
            this.pendingSends.delete(raw.guildId);
            clearTimeout(pending.timer);
            this.register(raw);
            pending.resolve(raw);
          } else {
            this.logger.debug(`发送中的消息更新 sendStatus=${String(raw.sendStatus)} msgId=${raw.msgId}`);
          }
        }
      }
      // 撤回后 QQ 会把 recallTime 从 '0' 改成时间戳。
      if (raw.recallTime && raw.recallTime !== '0' && raw.msgId) {
        this.emitRecall(raw);
      }
    }
  }

  /** 等一条满足条件的原始消息出现（合并转发的成品消息只能从推送里拿 msgId）。 */
  private waitForMessage(
    predicate: (raw: RawMessage) => boolean,
    timeoutMs: number,
    timeoutLabel: string,
  ): Promise<RawMessage> {
    return new Promise<RawMessage>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (raw: RawMessage) => {
          clearTimeout(timer);
          resolve(raw);
        },
      };
      const timer = setTimeout(() => {
        this.messageWaiters.delete(waiter);
        reject(new Error(timeoutLabel));
      }, timeoutMs);
      this.messageWaiters.add(waiter);
    });
  }

  onMsgRecall(chatType: number, uid: string, msgSeq: string): void {
    // 这个回调只是提示，不携带撤回者/原作者等可信数据（uid 是 peerUid，不是操作者）。
    // 权威的撤回信息来自随后 onMsgInfoListUpdate 的灰条更新，这里不再凭空伪造通知。
    const raw = this.bySeq.get(String(msgSeq));
    if (raw && raw.recallTime && raw.recallTime !== '0') {
      this.emitRecall(raw);
      return;
    }
    this.logger.debug(`收到撤回提示（等待消息更新）：chatType=${chatType} uid=${uid} msgSeq=${msgSeq}`);
  }

  /**
   * QQ 的 `onGroupListUpdate(updateType, groupList)` 是两个参数：
   * `updateType` 为 3（REMOVE）表示这些群被移除。老版本可能只传列表，
   * 所以两种形状都要认。
   */
  onGroupListUpdate(
    groups: GroupLike[] | { groupList?: GroupLike[] },
    updateType = 0,
  ): void {
    const list = Array.isArray(groups) ? groups : (groups?.groupList ?? []);
    for (const group of list) {
      if (!group?.groupCode) continue;
      if (updateType === 3) {
        this.groups.delete(Number(group.groupCode));
        continue;
      }
      this.groups.set(Number(group.groupCode), group);
      if (group.groupOwnerId?.memberUid) {
        this.uidToUin.set(
          group.groupOwnerId.memberUid,
          Number(group.groupOwnerId.memberUin ?? 0),
        );
      }
    }
    const waiters = this.groupWaiters;
    this.groupWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /** 启动时预热群列表与好友列表；失败不阻塞 OneBot 启动。 */
  async bootstrap(): Promise<void> {
    try {
      await this.refreshGroups();
    } catch (error) {
      this.logger.warn(`加载群列表失败：${(error as Error).message}`);
    }
    try {
      await this.loadFriends();
    } catch (error) {
      this.logger.debug(`加载好友列表失败：${(error as Error).message}`);
    }
  }

  private installListeners(): void {
    const msgService = this.msgService();
    if (msgService?.addKernelMsgListener) {
      const listener = {
        onRecvMsg: (messages: RawMessage[]) => this.onRawMessages(messages),
        onRecvActiveMsg: (messages: RawMessage[]) => this.onRawMessages(messages),
        onRecvGroupMsg: (messages: RawMessage[]) => this.onRawMessages(messages),
        // QQ 的 onAddSendMsg 只是“发送中”的残缺快照（peerUid/msgSeq 可能为空），
        // 不能用来构造事件或生成 OneBot 消息 ID；等 onMsgInfoListUpdate 的 sendStatus=SUCCESS 完整记录。
        onAddSendMsg: (message: RawMessage) => {
          this.logger.debug(`onAddSendMsg msgId=${message?.msgId ?? ''} guildId=${message?.guildId ?? ''} chatType=${message?.chatType ?? ''} sendStatus=${message?.sendStatus ?? ''}`);
        },
        onMsgInfoListUpdate: (messages: RawMessage[]) => this.onMsgInfoListUpdate(messages),
        onMsgRecall: (chatType: number, uid: string, msgSeq: string) => this.onMsgRecall(chatType, uid, msgSeq),
        onKickedOffLine: () => this.logger.warn('QQ 账号被踢下线'),
        onSelfOffline: () => this.logger.warn('QQ 账号离线'),
        onGroupFileInfoUpdate: (res: any) => this.onGroupFileInfoUpdate(res),
        onLineDev: (devices: any[]) => {
          this.onlineClients = Array.isArray(devices) ? devices : [];
        },
      };
      try {
        this.msgListenerId = msgService.addKernelMsgListener(listener);
      } catch (error) {
        this.logger.warn(`注册消息 listener 失败：${(error as Error).message}`);
      }
    }

    const groupService = this.groupService();
    if (groupService?.addKernelGroupListener) {
      const listener = {
        // 新版 QQ：onGroupListUpdate(updateType, groupList)。
        onGroupListUpdate: (first: unknown, second?: unknown) => {
          if (Array.isArray(second)) {
            this.onGroupListUpdate(second as GroupLike[], Number(first) || 0);
          } else if (Array.isArray(first)) {
            this.onGroupListUpdate(first as GroupLike[]);
          } else if (first && typeof first === 'object') {
            this.onGroupListUpdate(first as { groupList?: GroupLike[] });
          }
        },
        onGroupNotifiesUpdated: (...args: any[]) => {
          const notifies = this.extractNotifies(args);
          this.handleGroupNotifies(notifies, false);
          // 稍后统一按缓存补发 request 事件（需要异步解析 uid → uin）。
          void this.emitPendingGroupRequests(notifies);
        },
        onGroupSingleScreenNotifies: (...args: any[]) => {
          this.handleGroupNotifies(this.extractNotifies(args), false);
        },
      };
      try {
        this.groupListenerId = groupService.addKernelGroupListener(listener);
      } catch (error) {
        this.logger.warn(`注册群 listener 失败：${(error as Error).message}`);
      }
    }

    const buddyService = this.buddyService();
    if (buddyService?.addKernelBuddyListener) {
      const listener = {
        onBuddyReqChange: (...args: any[]) => {
          void this.emitFriendRequestsFromArgs(args);
        },
      };
      try {
        this.buddyListenerId = buddyService.addKernelBuddyListener(listener);
      } catch (error) {
        this.logger.debug(`注册好友 listener 失败：${(error as Error).message}`);
      }
    }
  }

  private async send(type: 'private' | 'group', params: BackendActionParams): Promise<{ message_id: number }> {
    const message = normalizeMessage(
      params.message as string | MessageSegment[] | undefined,
      Boolean(params.auto_escape),
    );
    if (message.length === 0) throw ActionError.badRequest('message 不能为空');

    const targetId = requiredId(type === 'group' ? params.group_id : params.user_id, type === 'group' ? 'group_id' : 'user_id');
    // 发送不依赖群列表缓存：QQ 的群列表是异步推送的，刚登录/刚启动时
    // cache 可能还是空的，但群消息已经能收到。直接构造 peer，让 QQ 自己校验。
    let peerUid = type === 'group' ? String(targetId) : await this.resolveUid(targetId);
    if (type === 'private' && !peerUid) {
      // 自动登录后好友列表可能还没拉完；发送时再强制刷新一次。
      await this.loadFriends(true);
      peerUid = await this.resolveUid(targetId);
    }
    const peer = type === 'group'
      ? { chatType: 2, peerUid, guildId: '' }
      : { chatType: 1, peerUid, guildId: '' };
    if (type === 'private' && !peer.peerUid) {
      throw ActionError.notFound(`无法把 QQ ${targetId} 转成 NTQQ uid，可能不是好友`);
    }

    // @ 需要群成员缓存来拿昵称和 atNtUid；发送前加载一次。
    if (type === 'group' && message.some(segment => segment.type === 'at')) {
      await this.loadMembers(targetId);
    }
    const elements = await messageToElements(message, {
      ...this.context(),
      groupId: type === 'group' ? targetId : undefined,
      media: this.mediaHooks(),
    });
    const raw = await this.dispatchElements(peer, elements);

    const event = rawToEvent(raw, this.context(), 'message_sent');
    if (type === 'private') event.target_id = targetId;
    this.emit(event);
    return { message_id: event.message_id };
  }

  /**
   * 调 sendMsg 并通过 `pendingSends` 等 QQ 回传带 msgId 的原始消息。
   * 普通发送、合并转发节点（发给自己拿 msgId）、群文件消息共用。
   */
  private async dispatchElements(
    peer: { chatType: number; peerUid: string; guildId: string },
    elements: any[],
  ): Promise<RawMessage> {
    const service = this.msgService();
    if (!service?.sendMsg) throw ActionError.unsupported('当前 QQNT 版本没有 sendMsg');
    const uniqueId = this.makeUniqueId(peer.chatType);
    peer.guildId = uniqueId;
    // 带媒体/文件的消息要等 QQ 上传完才回传消息，超时时间给得宽一些。
    const hasMedia = elements.some(element => element?.picElement || element?.pttElement || element?.videoElement || element?.fileElement);
    const timeoutMs = hasMedia ? 60_000 : 15_000;
    return new Promise<RawMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingSends.delete(uniqueId);
        reject(new Error('发送超时：QQ 没有回传消息 ID'));
      }, timeoutMs);
      this.pendingSends.set(uniqueId, { resolve, reject, timer });

      Promise.resolve(service.sendMsg('0', peer, elements, new Map()))
        .then((result: { result?: number; errMsg?: string } | undefined) => {
          if (result && typeof result.result === 'number' && result.result !== 0) {
            const pending = this.pendingSends.get(uniqueId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingSends.delete(uniqueId);
              reject(new Error(result.errMsg || `sendMsg 返回 ${result.result}`));
            }
          }
        })
        .catch((error: unknown) => {
          const pending = this.pendingSends.get(uniqueId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingSends.delete(uniqueId);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
    });
  }

  /**
   * 媒体段的上传钩子：把媒体写进 QQ 的富媒体缓存目录，并构造 QQ 认识的
   * picElement / pttElement / videoElement / fileElement，由 QQ 在 sendMsg
   * 时自己完成上传。
   */
  private mediaHooks(): MediaHooks {
    return {
      image: data => this.buildImageElement(data),
      record: data => this.buildRecordElement(data),
      video: data => this.buildVideoElement(data),
      file: data => this.buildFileElement(data),
    };
  }

  private async buildImageElement(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const loaded = await loadMediaBytes(mediaSourceOf(data), 'image');
    const info = detectImage(loaded.bytes);
    if (!info) {
      throw ActionError.badRequest(`无法识别的图片格式：${loaded.fileName || loaded.source}`);
    }
    const md5 = md5Hex(loaded.bytes);
    const fileName = withExtension(loaded.fileName, `${md5}${info.ext}`);
    const subType = Number(data.sub_type ?? 0) === 1 ? 1 : 0;
    const target = await this.cacheMediaFile({
      md5,
      fileName,
      bytes: loaded.bytes,
      elementType: 2,
      elementSubType: subType,
      fallbackExt: info.ext,
    });
    const summary = typeof data.summary === 'string' && data.summary ? data.summary : '[图片]';
    return {
      elementType: 2,
      elementId: '',
      picElement: {
        md5HexStr: md5,
        fileSize: String(loaded.bytes.length),
        picWidth: info.width,
        picHeight: info.height,
        fileName,
        sourcePath: target,
        original: true,
        picType: info.picType,
        picSubType: subType,
        fileUuid: '',
        fileSubId: '',
        thumbFileSize: 0,
        summary,
      },
    };
  }

  private async buildRecordElement(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const loaded = await loadMediaBytes(mediaSourceOf(data), 'record');
    const silk = await toSilk(loaded.bytes, loaded.fileName || loaded.source || 'voice');
    const md5 = md5Hex(silk.silk);
    const fileName = `${md5}.silk`;
    const target = await this.cacheMediaFile({
      md5,
      fileName,
      bytes: silk.silk,
      elementType: 4,
      elementSubType: 0,
      fallbackExt: '.silk',
    });
    // QQ 的 pttElement.duration 单位是秒，最少 1 秒。
    const duration = Math.max(1, Math.round(silk.durationMs / 1000));
    return {
      elementType: 4,
      elementId: '',
      pttElement: {
        fileName,
        filePath: target,
        md5HexStr: md5,
        fileSize: String(silk.silk.length),
        duration,
        formatType: 1,
        voiceType: 1,
        voiceChangeType: 0,
        canConvert2Text: true,
        waveAmplitudes: [0, 18, 9, 23, 16, 17, 16, 15, 44, 17, 24, 20, 14, 15, 17],
        fileSubId: '',
        playState: 1,
        autoConvertText: 0,
        storeID: 0,
        otherBusinessInfo: { aiVoiceType: 0 },
      },
    };
  }

  private async buildVideoElement(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const loaded = await loadMediaBytes(mediaSourceOf(data), 'video');
    const info = detectVideo(loaded.bytes, loaded.fileName || loaded.source || 'video.mp4');
    const md5 = md5Hex(loaded.bytes);
    const ext = info.format === 8 ? '.mov' : '.mp4';
    const fileName = withExtension(loaded.fileName, `${md5}${ext}`);
    const target = await this.cacheMediaFile({
      md5,
      fileName,
      bytes: loaded.bytes,
      elementType: 5,
      elementSubType: 0,
      fallbackExt: ext,
    });
    // 不引入 ffmpeg：用一张渐变占位图作为封面，避免 videoElement 缺 thumbPath。
    const thumb = createVideoThumbnail();
    const thumbMd5 = md5Hex(thumb);
    // QQ 按视频 md5 找封面：文件名必须是 <videoMd5>_0.png。
    const thumbPath = await this.cacheVideoThumbnail(target, `${md5}_0.png`, thumb);
    this.logger.debug(
      `视频 ${fileName}：${info.width}x${info.height} ${Math.round(info.durationSec)}s`
      + `${info.parsed ? '' : '（容器信息未解析，使用默认值）'}`,
    );
    return {
      elementType: 5,
      elementId: '',
      videoElement: {
        fileName,
        filePath: target,
        videoMd5: md5,
        thumbMd5,
        fileTime: Math.max(1, Math.round(info.durationSec)),
        fileFormat: info.format,
        fileWidth: info.width,
        fileHeight: info.height,
        thumbPath: new Map([[0, thumbPath]]),
        thumbSize: thumb.length,
        thumbWidth: info.width,
        thumbHeight: info.height,
        fileSize: String(loaded.bytes.length),
        fileUuid: '',
        fileSubId: '',
      },
    };
  }

  private async buildFileElement(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const loaded = await loadMediaBytes(mediaSourceOf(data), 'file');
    const md5 = md5Hex(loaded.bytes);
    const rawName = typeof data.name === 'string' && data.name.trim()
      ? data.name.trim()
      : loaded.fileName;
    const fileName = rawName || `${md5}.bin`;
    const target = await this.cacheMediaFile({
      md5,
      fileName,
      bytes: loaded.bytes,
      elementType: 3,
      elementSubType: 0,
      fallbackExt: path.extname(fileName) || '.bin',
    });
    return {
      elementType: 3,
      elementId: '',
      fileElement: {
        fileName,
        filePath: target,
        fileSize: String(loaded.bytes.length),
        fileMd5: md5,
        folderId: '',
      },
    };
  }

  /** 视频封面放在缓存目录的 Thumb 子目录；拿不到缓存路径时就放临时目录旁边。 */
  private async cacheVideoThumbnail(videoPath: string, fileName: string, bytes: Buffer): Promise<string> {
    const dir = videoPath.replace(/[\\/]Ori[\\/]/, `${path.sep}Thumb${path.sep}`);
    const target = path.join(path.dirname(dir), fileName);
    try {
      return await writeMediaFile(target, bytes);
    } catch (error) {
      this.logger.warn(`写入视频封面失败，改用临时目录：${(error as Error).message}`);
      return writeMediaFile(
        path.join(path.dirname(mediaFallbackPath('thumb', '.png')), fileName),
        bytes,
      );
    }
  }

  private async cacheMediaFile(input: {
    md5: string;
    fileName: string;
    bytes: Buffer;
    elementType: number;
    elementSubType: number;
    fallbackExt: string;
  }): Promise<string> {
    const cached = this.richMediaCachePath(input);
    if (cached) {
      try {
        return await writeMediaFile(cached, input.bytes);
      } catch (error) {
        this.logger.warn(`写入 QQ 媒体缓存失败，改用临时目录：${(error as Error).message}`);
      }
    }
    const fallback = mediaFallbackPath(input.md5, input.fallbackExt);
    return writeMediaFile(fallback, input.bytes);
  }

  /**
   * QQ 不同版本暴露的缓存路径 API 不一样：3.2 同时有 ForGuild 和 MobileQQSend
   * 两个变体。逐个尝试，拿不到就返回 null 走临时目录。
   */
  private richMediaCachePath(input: {
    md5: string;
    fileName: string;
    elementType: number;
    elementSubType: number;
  }): string | null {
    const service = this.msgService();
    if (!service) return null;
    const params = {
      md5HexStr: input.md5,
      fileName: input.fileName,
      elementType: input.elementType,
      elementSubType: input.elementSubType,
      thumbSize: 0,
      needCreate: true,
      downloadType: 1,
      file_uuid: '',
    };
    const candidates = [
      ['getRichMediaFilePathForGuild', service.getRichMediaFilePathForGuild],
      ['getRichMediaFilePathForMobileQQSend', service.getRichMediaFilePathForMobileQQSend],
      ['getRichMediaFilePath', service.getRichMediaFilePath],
    ] as const;
    for (const [name, fn] of candidates) {
      if (typeof fn !== 'function') continue;
      try {
        const result = fn.call(service, params);
        const text = typeof result === 'string' ? result : '';
        if (text && /[\\/]/.test(text)) {
          this.logger.debug(`媒体缓存路径（${name}）：${text}`);
          return text;
        }
      } catch (error) {
        this.logger.debug(`${name} 不可用：${(error as Error).message}`);
      }
    }
    this.logger.warn('QQNT 没有暴露富媒体缓存路径 API，媒体会使用临时目录路径');
    return null;
  }

  private recallKey(raw: RawMessage): string {
    return `${raw.chatType}/${raw.peerUid}/${raw.msgId}`;
  }

  private async deleteMessage(params: BackendActionParams): Promise<null> {
    const id = requiredId(params.message_id, 'message_id');
    const raw = this.messages.get(id);
    if (!raw) throw ActionError.notFound(`消息 ${id} 不在缓存中`);
    // 已撤回的消息再次撤回是幂等操作：mock 同样返回 null 且不重复发通知。
    if (this.recalled.has(this.recallKey(raw))) return null;
    const peer = { chatType: raw.chatType, peerUid: raw.peerUid, guildId: '' };
    const service = this.msgService();
    if (!service?.recallMsg) throw ActionError.unsupported('当前 QQNT 版本没有 recallMsg');
    try {
      const result = await this.withTimeout(
        'recallMsg',
        Promise.resolve(service.recallMsg(peer, [raw.msgId])) as Promise<unknown>,
        1500,
      );
      if (result !== undefined) assertResult(result as { result?: number; errMsg?: string } | undefined, '撤回消息失败');
    } catch (error) {
      if (error instanceof ActionError) throw error;
      throw ActionError.internal(`撤回消息失败：${(error as Error).message}`);
    }
    return null;
  }

  private async getMessage(params: BackendActionParams): Promise<Record<string, unknown>> {
    const id = requiredId(params.message_id, 'message_id');
    let raw = this.messages.get(id);
    if (!raw) {
      // 缓存没有时，尝试用 QQ 的消息接口拉取历史消息。回复消息的
      // replyElement 里有目标 msgId，收到回复时已经记下了它属于哪个 peer。
      const internalId = this.ids.toInternal(id);
      const peer = this.messagePeers.get(id);
      const service = this.msgService();
      if (internalId && peer && typeof service?.getMsgsByMsgId === 'function') {
        try {
          const result = await service.getMsgsByMsgId(peer, [internalId]);
          raw = result?.msgList?.[0] as RawMessage | undefined;
          if (raw) this.register(raw);
        } catch (error) {
          this.logger.debug(`get_msg 从 QQ 拉取 ${id} 失败：${(error as Error).message}`);
        }
      }
    }
    if (!raw) throw ActionError.notFound(`消息 ${id} 不在缓存中`);
    return rawToMessageInfo(raw, this.context());
  }

  private getHistory(params: BackendActionParams, type: 'group' | 'private'): { messages: Record<string, unknown>[] } {
    const count = Math.min(100, Math.max(1, Number(params.count) || 20));
    const target = type === 'group'
      ? requiredId(params.group_id, 'group_id')
      : requiredId(params.user_id, 'user_id');
    const rows = [...this.messages.values()]
      .filter(raw => (type === 'group'
        ? Number(raw.chatType) === 2 && Number(raw.peerUid) === target
        : Number(raw.chatType) !== 2
          && (Number(raw.senderUin) === target || Number(raw.peerUin) === target)))
      .slice(-count)
      .map(raw => rawToMessageInfo(raw, this.context()));
    return { messages: rows };
  }

  private async getStrangerInfo(params: BackendActionParams): Promise<Record<string, unknown>> {
    const userId = requiredId(params.user_id, 'user_id');
    const uid = await this.resolveUid(userId);
    if (!uid) throw ActionError.notFound(`用户 ${userId} 不存在`);
    const service = this.profileService();
    let profile: any;
    try {
      // NapCat 的好友资料读取用 callfrom='nodeStore'；传 '0' 时真机可能返回空资料。
      const map = await service?.getCoreAndBaseInfo?.('nodeStore', [uid]);
      profile = mapEntry(map, uid);
    } catch (error) {
      this.logger.debug(`getCoreAndBaseInfo 查询陌生人失败：${(error as Error).message}`);
    }
    if (!profile?.coreInfo && !profile?.nick && !profile?.nickname && typeof service?.getUserDetailInfoByUin === 'function') {
      try {
        const detail: any = await service.getUserDetailInfoByUin(String(userId));
        profile = detail?.detail?.simpleInfo ?? profile;
      } catch (error) {
        this.logger.debug(`getUserDetailInfoByUin 查询陌生人失败：${(error as Error).message}`);
      }
    }
    const core = (profile?.coreInfo ?? {}) as Record<string, unknown>;
    const base = (profile?.baseInfo ?? {}) as Record<string, unknown>;
    const rawSex = base.sex ?? profile?.sex;
    return {
      user_id: userId,
      nickname: String(profile?.nick ?? profile?.nickname ?? core.nick ?? ''),
      sex: Number(rawSex) === 1 ? 'male' : Number(rawSex) === 2 ? 'female' : 'unknown',
      age: Number(base.age ?? profile?.age ?? 0) || 0,
    };
  }

  private async setGroupBan(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const duration = Math.max(0, Number(params.duration) || 0);
    const member = await this.requireMember(groupId, userId);
    // NTQQ 的 timeStamp 参数是「禁言秒数」，0 表示解除；不是绝对时间戳。
    const result = await this.groupService()?.setMemberShutUp?.(String(groupId), [{
      uid: member.uid,
      timeStamp: duration,
    }]);
    assertResult(result, '禁言失败');
    return null;
  }

  private async setGroupWholeBan(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const result = await this.groupService()?.setGroupShutUp?.(String(groupId), Boolean(params.enable));
    assertResult(result, '全员禁言失败');
    return null;
  }

  private async kickMember(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const member = await this.requireMember(groupId, userId);
    await this.groupService()?.kickMember?.(String(groupId), [member.uid], false, '');
    return null;
  }

  private async setGroupAdmin(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const member = await this.requireMember(groupId, userId);
    await this.groupService()?.modifyMemberRole?.(String(groupId), member.uid, Boolean(params.enable) ? 3 : 2);
    return null;
  }

  private async setGroupCard(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const member = await this.requireMember(groupId, userId);
    const card = typeof params.card === 'string' ? params.card : '';
    const result = await this.groupService()?.modifyMemberCardName?.(
      String(groupId),
      member.uid,
      card,
    );
    assertResult(result, '设置群名片失败');
    // QQ 不会立刻回推成员列表更新；先改本地缓存，避免随后的 get_group_member_info 读到旧名片。
    member.cardName = card;
    return null;
  }

  private async setGroupName(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const name = typeof params.group_name === 'string' ? params.group_name.trim() : '';
    if (!name) throw ActionError.badRequest('group_name 不能为空');
    const result = await this.groupService()?.modifyGroupName?.(String(groupId), name, false);
    assertResult(result, '修改群名失败');
    return null;
  }

  private async leaveGroup(params: BackendActionParams): Promise<null> {
    const groupId = requiredId(params.group_id, 'group_id');
    const service = this.groupService();
    if (service?.quitGroupV2) {
      const result = await service.quitGroupV2({ groupCode: String(groupId), needDeleteLocalMsg: false });
      assertResult(result, '退出群聊失败');
    } else if (service?.quitGroup) {
      service.quitGroup(String(groupId));
    } else {
      throw ActionError.unsupported('当前 QQNT 版本没有 quitGroup');
    }
    return null;
  }

  private async requireGroup(groupIdValue: unknown): Promise<GroupLike> {
    const groupId = requiredId(groupIdValue, 'group_id');
    await this.refreshGroups();
    const group = this.groups.get(groupId);
    if (!group) throw ActionError.notFound(`群 ${groupId} 不存在`);
    return group;
  }

  /**
   * 原生服务偶尔不 resolve（QQ 刚登录或状态异常时），超时后继续启动流程，
   * 避免整个插件卡在 bootstrap 上。
   */
  private async withTimeout<T>(label: string, promise: Promise<T> | undefined, ms: number): Promise<T | undefined> {
    if (!promise) return undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        this.logger.debug(`${label} 超过 ${ms}ms 未返回，跳过`);
        resolve(undefined);
      }, ms);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  private async refreshGroups(timeoutMs = 3000): Promise<void> {
    if (this.groups.size > 0) return;
    const service = this.groupService();
    if (!service?.getGroupList) return;
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<void>((resolve) => {
      this.groupWaiters.push(resolve);
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      const result = await this.withTimeout('getGroupList', service.getGroupList(true), timeoutMs) as any;
      const inline = result?.groupList ?? result?.result?.groupList;
      if (Array.isArray(inline) && inline.length > 0) this.onGroupListUpdate(inline);
    } catch (error) {
      this.logger.debug(`getGroupList 失败：${(error as Error).message}`);
    } finally {
      if (timer) clearTimeout(timer);
      const pending = this.groupWaiters;
      this.groupWaiters = [];
      for (const resolve of pending) resolve();
    }
    await wait;
  }

  private async loadMembers(groupId: number): Promise<void> {
    if (this.members.has(groupId)) return;
    const waiters = this.memberWaiters.get(groupId) ?? [];
    const service = this.groupService();
    if (!service?.getAllMemberList) return;

    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<void>((resolve) => {
      waiters.push(resolve);
      this.memberWaiters.set(groupId, waiters);
      timer = setTimeout(resolve, 5000);
    });
    try {
      const result = await this.withTimeout('getAllMemberList', service.getAllMemberList(String(groupId), true), 5000) as any;
      const infos = result?.result?.infos;
      const map = new Map<string, MemberLike>();
      if (infos instanceof Map) {
        for (const member of infos.values()) map.set(member.uid, member);
      } else if (Array.isArray(infos)) {
        for (const member of infos as MemberLike[]) map.set(member.uid, member);
      } else if (infos && typeof infos === 'object') {
        for (const member of Object.values(infos) as MemberLike[]) map.set(member.uid, member);
      }
      for (const member of map.values()) {
        if (member.uin) this.uidToUin.set(member.uid, Number(member.uin));
      }
      this.members.set(groupId, map);
    } catch (error) {
      this.logger.warn(`加载群 ${groupId} 成员失败：${(error as Error).message}`);
    } finally {
      if (timer) clearTimeout(timer);
      const pending = this.memberWaiters.get(groupId) ?? [];
      this.memberWaiters.delete(groupId);
      for (const resolve of pending) resolve();
    }
    await wait;
  }

  private async loadFriends(force = false): Promise<void> {
    if (!force && this.friends.size > 0) return;
    const service = this.buddyService();
    if (!service?.getBuddyListV2) return;
    let result: any;
    try {
      // 新版本是 (callFrom, isPullRefresh, reqType)，旧版本只有两参。
      result = await this.withTimeout('getBuddyListV2', service.getBuddyListV2('0', true, 0), 5000);
    } catch {
      result = await this.withTimeout('getBuddyListV2(legacy)', service.getBuddyListV2('0', 0), 5000);
    }
    const uids: string[] = (result?.data ?? []).flatMap((category: { buddyUids?: string[] }) => category.buddyUids ?? []);
    if (uids.length === 0) return;
    let profiles: any;
    try {
      profiles = await this.withTimeout('getCoreAndBaseInfo', this.profileService()?.getCoreAndBaseInfo?.('nodeStore', uids), 5000);
    } catch (error) {
      this.logger.warn(`读取好友资料失败：${(error as Error).message}`);
      return;
    }
    const entries: Array<[string, any]> = [];
    if (profiles && typeof profiles.forEach === 'function') {
      profiles.forEach((profile: any, uid: string) => entries.push([String(uid), profile]));
    } else if (profiles && typeof profiles === 'object') {
      for (const [uid, profile] of Object.entries(profiles)) entries.push([uid, profile]);
    }
    if (entries.length === 0) return;
    for (const [uid, profile] of entries) {
      const info = friendToInfo(profile as Record<string, unknown>);
      if (!info.user_id) continue;
      this.friends.set(info.user_id, info);
      this.uinToUid.set(info.user_id, uid);
      this.uidToUin.set(uid, info.user_id);
    }
  }

  private findMember(groupId: number, userId: number): MemberLike | undefined {
    for (const member of this.members.get(groupId)?.values() ?? []) {
      if (Number(member.uin) === userId) return member;
    }
    return undefined;
  }

  private async requireMember(groupId: number, userId: number): Promise<MemberLike> {
    await this.loadMembers(groupId);
    const member = this.findMember(groupId, userId);
    if (!member) throw ActionError.notFound(`群 ${groupId} 中不存在成员 ${userId}`);
    return member;
  }

  private resolveUin(uid: string): number {
    if (!uid) return 0;
    const cached = this.uidToUin.get(uid);
    if (cached) return cached;
    for (const map of this.members.values()) {
      const member = map.get(uid);
      if (member?.uin) {
        const uin = Number(member.uin);
        this.uidToUin.set(uid, uin);
        this.uinToUid.set(uin, uid);
        return uin;
      }
    }
    try {
      const map = this.profileService()?.getUinByUid?.('0', [uid]);
      if (map instanceof Map) {
        const uin = Number(map.get(uid));
        if (uin) {
          this.uidToUin.set(uid, uin);
          this.uinToUid.set(uin, uid);
          return uin;
        }
      }
    } catch {
      // ignore
    }
    return 0;
  }

  private async resolveUid(uin: number): Promise<string> {
    const cached = this.uinToUid.get(uin);
    if (cached) return cached;
    try {
      const map = await this.profileService()?.getUidByUin?.('0', [String(uin)]);
      if (map instanceof Map) {
        const uid = String(map.get(String(uin)) ?? map.get(uin as unknown as string) ?? '');
        if (uid) {
          this.uinToUid.set(uin, uid);
          this.uidToUin.set(uid, uin);
          return uid;
        }
      }
    } catch {
      // ignore
    }
    for (const map of this.members.values()) {
      for (const member of map.values()) {
        if (Number(member.uin) === uin) {
          this.uinToUid.set(uin, member.uid);
          this.uidToUin.set(member.uid, uin);
          return member.uid;
        }
      }
    }
    return '';
  }

  private emitRecall(raw: RawMessage): void {
    if (!raw.msgId) return;
    const key = this.recallKey(raw);
    if (this.recalled.has(key)) return;
    this.recalled.add(key);
    if (this.recalled.size > 2000) {
      // LRU：只淘汰最老的一条，不能 clear()，否则正在撤回中的消息会重复发通知。
      const oldest = this.recalled.values().next().value;
      if (oldest !== undefined) this.recalled.delete(oldest);
    }
    const oneBotId = this.ids.toOneBot(raw.msgId);
    const isGroup = raw.chatType === 2;
    const revoke = (raw.elements ?? [])
      .map(element => element.grayTipElement?.revokeElement)
      .find((element): element is NonNullable<typeof element> => Boolean(element));
    const authorUin = Number(raw.senderUin) || this.resolveUin(raw.senderUid) || 0;
    const peerUin = Number(raw.peerUin) || this.resolveUin(raw.peerUid) || 0;
    // 撤回灰条里的 operatorUid 才是真正的操作者（管理员撤回别人消息时不是 selfId）。
    const operatorUin = (revoke?.operatorUid ? this.resolveUin(revoke.operatorUid) : 0) || this.selfId;
    if (!isGroup) {
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: this.selfId,
        post_type: 'notice',
        notice_type: 'friend_recall',
        user_id: peerUin || authorUin,
        message_id: oneBotId,
      } as OneBotEvent);
      return;
    }
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: this.selfId,
      post_type: 'notice',
      notice_type: 'group_recall',
      group_id: Number(raw.peerUid) || peerUin,
      operator_id: operatorUin,
      user_id: authorUin,
      message_id: oneBotId,
    } as OneBotEvent);
  }

  private register(raw: RawMessage): void {
    // 先记录 reply 目标，即使当前消息本身没有 msgId，也能让 get_msg 找到
    // 被回复消息所属的群 / 好友。
    this.rememberReplyTargets(raw);
    if (!raw.msgId) return;
    const id = this.ids.toOneBot(raw.msgId);
    this.rememberPeer(id, raw);
    if (!this.messages.has(id)) {
      this.messages.set(id, raw);
      this.messageOrder.push(id);
      if (this.messageOrder.length > 2000) {
        const oldest = this.messageOrder.shift();
        if (oldest !== undefined) this.messages.delete(oldest);
      }
    }
    this.byMsgId.set(raw.msgId, raw);
    if (raw.msgSeq) this.bySeq.set(String(raw.msgSeq), raw);
    if (raw.senderUid && raw.senderUin) {
      this.uidToUin.set(raw.senderUid, Number(raw.senderUin));
      this.uinToUid.set(Number(raw.senderUin), raw.senderUid);
    }
  }

  private rememberPeer(oneBotId: number, raw: RawMessage): void {
    if (!raw.peerUid) return;
    this.messagePeers.set(oneBotId, {
      chatType: raw.chatType,
      peerUid: raw.peerUid,
      guildId: raw.guildId ?? '',
    });
    if (this.messagePeers.size > 5000) {
      const oldest = this.messagePeers.keys().next().value;
      if (oldest !== undefined) this.messagePeers.delete(oldest);
    }
  }

  private rememberReplyTargets(raw: RawMessage): void {
    for (const element of raw.elements ?? []) {
      const replyId = element.replyElement?.replayMsgId;
      if (!replyId) continue;
      this.rememberPeer(this.ids.toOneBot(replyId), raw);
    }
  }

// ===================================================================
  // 0.4.0：补齐 OneBot 11 标准接口与 go-cqhttp 常用扩展。
  // 能走 QQNT wrapper 的直接走 wrapper；wrapper 没有的走 OIDB 实验通道
  // （见 oidb.ts，失败时返回 1404 并说明原因）。
  // ===================================================================

  private readonly friendReqSeen = new Set<string>();
  private readonly groupReqSeen = new Set<string>();
  private readonly groupReqEmitted = new Set<string>();

  /**
   * QQNT 的灰条（grayTipElement）不是普通消息，而是系统/互动提示：
   *  - JSON (17) busiId=1061 → notify/poke；19324 → friend_add；2401 → essence；
   *    items[last].txt==='头衔' → notify/title；其余带真实发送者的 → notify/gray_tip。
   *  - GROUP (4) type=5 → notify/group_name；type=8 → group_ban；type=1 且成员是自己 → group_increase。
   *  - XMLMSG (12) templId=10382 → group_msg_emoji_like。
   * 只含灰条元素的原始消息会被消费掉（不再作为空消息事件发出）；若同一消息里
   * 还有普通段，则保留普通消息。返回值表示是否消费。
   */
  private handleRawGrayTips(raw: RawMessage): boolean {
    let hasGray = false;
    let hasContent = false;
    for (const element of raw.elements ?? []) {
      if (element.grayTipElement) {
        hasGray = true;
        try {
          this.dispatchGrayTip(raw, element.grayTipElement as any);
        } catch (error) {
          this.logger.debug(`灰条解析失败：${(error as Error).message}`);
        }
      } else if (element.elementType !== 8) {
        hasContent = true;
      }
    }
    return hasGray && !hasContent;
  }

  private dispatchGrayTip(raw: RawMessage, gray: any): void {
    const sub = Number(gray.subElementType ?? 0);
    const isGroup = raw.chatType === 2;
    const groupId = isGroup ? Number(raw.peerUid) || 0 : 0;
    const now = Math.floor(Date.now() / 1000);
    const jsonEl = gray.jsonGrayTipElement ?? gray.jsonGrayTip ?? {};
    const busiId = String(jsonEl.busiId ?? gray.busiId ?? '');

    if (sub === 17 || (sub === 0 && busiId)) {
      if (busiId === '1061') {
        this.emitPokeFromGray(raw, jsonEl);
        return;
      }
      if (busiId === '19324') {
        // 好友添加成功灰条（私聊）。user_id 取对方。
        const userId = Number(raw.senderUin) || this.resolveUin(raw.senderUid) || Number(raw.peerUid) || 0;
        this.emit({
          time: now,
          self_id: this.selfId,
          post_type: 'notice',
          notice_type: 'friend_add',
          user_id: userId,
        } as unknown as OneBotEvent);
        return;
      }
      if (busiId === '2401') {
        void this.emitEssenceFromGray(raw, jsonEl);
        return;
      }
      let parsed: any;
      try {
        parsed = JSON.parse(String(jsonEl.jsonStr ?? jsonEl.content ?? ''));
      } catch {
        parsed = undefined;
      }
      const items: any[] = Array.isArray(parsed?.items) ? parsed.items : [];
      const lastTxt = String(items[items.length - 1]?.txt ?? '');
      if (lastTxt === '头衔' && isGroup) {
        // 群头衔变更：items[1].param[0] 是成员 QQ，items[3].txt 是新头衔。
        const memberUin = Number(items[1]?.param?.[0] ?? 0);
        const title = String(items[3]?.txt ?? '');
        if (memberUin && title) {
          this.emit({
            time: now,
            self_id: this.selfId,
            post_type: 'notice',
            notice_type: 'notify',
            sub_type: 'title',
            group_id: groupId,
            user_id: memberUin,
            title,
          } as unknown as OneBotEvent);
          return;
        }
      }
      // 其余 JSON 灰条（含“移出”“加入群”等模板）：仅群聊且带真实发送者时上报，
      // 供使用者检测伪造灰条/自定义扩展（与 NapCat notify/gray_tip 一致）。
      const senderUin = Number(raw.senderUin) || 0;
      if (isGroup && senderUin) {
        this.emit({
          time: now,
          self_id: this.selfId,
          post_type: 'notice',
          notice_type: 'notify',
          sub_type: 'gray_tip',
          group_id: groupId,
          user_id: senderUin,
          message_id: this.ids.toOneBot(raw.msgId),
          busi_id: busiId,
          content: String(jsonEl.jsonStr ?? ''),
          raw_info: {
            msgSeq: raw.msgSeq,
            msgTime: raw.msgTime,
            msgId: raw.msgId,
            json: parsed,
          },
        } as unknown as OneBotEvent);
      }
      return;
    }

    if (sub === 4) {
      const el: any = gray.groupElement ?? {};
      const type = Number(el.type ?? 0);
      const memberUid = String(el.memberUid ?? el.shutUp?.member?.uid ?? '');
      const adminUid = String(el.adminUid ?? el.shutUp?.admin?.uid ?? '');
      if (type === 5 && isGroup) {
        // KGROUPNAMEMODIFIED
        const name = String(el.groupName ?? el.name ?? '');
        if (!name) return;
        const userId = Number(raw.senderUin) || this.resolveUin(memberUid || adminUid || String(raw.senderUid ?? '')) || 0;
        this.emit({
          time: now,
          self_id: this.selfId,
          post_type: 'notice',
          notice_type: 'notify',
          sub_type: 'group_name',
          group_id: groupId,
          user_id: userId,
          name_new: name,
        } as unknown as OneBotEvent);
        return;
      }
      if (type === 8 && isGroup) {
        // KSHUTUP：duration>0 为禁言，<=0 为解禁；member.uid 为空表示全员。
        // 全员禁言时按 NapCat 口径把 duration 记为 -1（表示“直到手动解除”）。
        const shutUp: any = el.shutUp ?? {};
        let duration = Number(shutUp.duration ?? 0);
        const subType: 'ban' | 'lift_ban' = duration > 0 ? 'ban' : 'lift_ban';
        const isAll = !memberUid;
        const userId = isAll ? 0 : (this.resolveUin(memberUid) || 0);
        if (isAll && duration > 0) duration = -1;
        if (!isAll && !userId) return;
        const operatorId = Number(shutUp.admin?.uin) || this.resolveUin(adminUid) || 0;
        this.emit({
          time: now,
          self_id: this.selfId,
          post_type: 'notice',
          notice_type: 'group_ban',
          sub_type: subType,
          group_id: groupId,
          user_id: userId,
          operator_id: operatorId,
          duration,
        } as unknown as OneBotEvent);
        return;
      }
      if (type === 1 && isGroup && memberUid && memberUid === this.selfUid) {
        // 机器人自己被拉进群：KMEMBERADD。
        this.emit({
          time: now,
          self_id: this.selfId,
          post_type: 'notice',
          notice_type: 'group_increase',
          sub_type: 'approve',
          group_id: groupId,
          user_id: this.selfId,
          operator_id: this.resolveUin(adminUid) || 0,
        } as unknown as OneBotEvent);
      }
      return;
    }

    if (sub === 12) {
      const xml = gray.xmlElement ?? {};
      if (String(xml.templId ?? '') === '10382' && xml.content) {
        this.emitEmojiLikeFromXml(raw, String(xml.content));
      }
      return;
    }
    // 撤回由 onMsgRecall/onMsgInfoListUpdate 统一处理，这里不重复上报。
  }

  private emitPokeFromGray(raw: RawMessage, json: any): void {
    let parsed: any;
    try {
      parsed = JSON.parse(String(json?.jsonStr ?? json?.content ?? ''));
    } catch {
      parsed = undefined;
    }
    const items: any[] = Array.isArray(parsed?.items) ? parsed.items : [];
    const uids = items.map((item: any) => String(item?.uid ?? item?.uin ?? '')).filter(Boolean);
    const isGroup = raw.chatType === 2;
    let userId = 0;
    let targetId = 0;
    let rawInfo: any[] = items;
    if (uids.length >= 2) {
      // items[0] 是发起者 uid、items[1] 是被戳者 uid（群/私聊一致）。
      const senderUid = uids[0];
      const targetUid = uids[1];
      if (senderUid === this.selfUid) return;
      if (targetUid !== this.selfUid) return;
      userId = this.resolveUin(senderUid) || Number(raw.senderUin) || 0;
      targetId = this.selfId;
    } else if (json?.xmlToJsonParam) {
      // 模板型灰条兜底（未在真机验证）：templParam 里的 uin_str1/uin_str2 是 QQ 号。
      const tp = json.xmlToJsonParam.templParam;
      const get = (key: string): string => {
        const value = tp instanceof Map ? tp.get(key) : tp?.[key];
        return value == null ? '' : String(value);
      };
      const senderUin = Number(get('uin_str1') || 0);
      const targetUin = Number(get('uin_str2') || 0);
      if (!senderUin || !targetUin) return;
      if (senderUin === this.selfId) return;
      if (targetUin !== this.selfId) return;
      userId = senderUin;
      targetId = this.selfId;
      rawInfo = [];
    } else {
      return;
    }
    const event: Record<string, unknown> = {
      time: Math.floor(Date.now() / 1000),
      self_id: this.selfId,
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      user_id: userId,
      target_id: targetId,
    };
    if (isGroup) event.group_id = Number(raw.peerUid) || 0;
    // OneBot 标准字段之外保留 raw_info（NapCat 形状）；私聊带 sender_id。
    if (rawInfo.length) event.raw_info = rawInfo;
    if (!isGroup) event.sender_id = userId;
    this.emit(event as unknown as OneBotEvent);
  }

  private async emitEssenceFromGray(raw: RawMessage, json: any): Promise<void> {
    let parsed: any;
    try {
      parsed = JSON.parse(String(json?.jsonStr ?? ''));
    } catch {
      return;
    }
    const jp = String(parsed?.items?.[0]?.jp ?? '');
    if (!jp) return;
    let msgSeq = '';
    let groupCode = '';
    try {
      const url = new URL(jp, 'https://q.qq.com/');
      msgSeq = url.searchParams.get('msgSeq') ?? url.searchParams.get('msgseq') ?? '';
      groupCode = url.searchParams.get('groupCode') ?? url.searchParams.get('groupcode') ?? '';
    } catch {
      return;
    }
    if (!msgSeq) return;
    const targetRaw = this.bySeq.get(msgSeq);
    const groupId = Number(groupCode || raw.peerUid) || 0;
    const senderUid = String(targetRaw?.senderUid ?? raw.senderUid ?? '');
    const userId = targetRaw
      ? (Number(targetRaw.senderUin) || this.resolveUin(senderUid) || 0)
      : (await this.uinOfUid(senderUid));
    const messageId = targetRaw ? this.ids.toOneBot(targetRaw.msgId) : 0;
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: this.selfId,
      post_type: 'notice',
      notice_type: 'essence',
      sub_type: 'add',
      group_id: groupId,
      sender_id: userId,
      operator_id: userId,
      message_id: messageId,
      user_id: userId,
    } as unknown as OneBotEvent);
  }

  private emitEmojiLikeFromXml(raw: RawMessage, xml: string): void {
    const attr = (tag: string, name: string): string => {
      const m = new RegExp(`<${tag}\\b[^>]*\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(xml);
      return m?.[1] ?? '';
    };
    const senderUin = attr('qq', 'jp');
    const msgSeq = attr('url', 'msgseq');
    const emojiId = attr('face', 'id');
    if (!senderUin || !msgSeq || !emojiId) return;
    const target = this.bySeq.get(msgSeq);
    if (!target) return;
    this.emit({
      time: Math.floor(Date.now() / 1000),
      self_id: this.selfId,
      post_type: 'notice',
      notice_type: 'group_msg_emoji_like',
      group_id: Number(raw.peerUid) || 0,
      user_id: Number(senderUin) || 0,
      message_id: this.ids.toOneBot(target.msgId),
      likes: [{ emoji_id: emojiId, count: 1 }],
      is_add: true,
      message_seq: String(msgSeq),
    } as unknown as OneBotEvent);
  }

  private async uinOfUid(uid: string): Promise<number> {
    if (!uid) return 0;
    const cached = this.resolveUin(uid);
    if (cached) return cached;
    try {
      const map = await this.profileService()?.getUinByUid?.('0', [uid]);
      if (map instanceof Map) {
        const uin = Number(map.get(uid));
        if (uin) {
          this.uidToUin.set(uid, uin);
          this.uinToUid.set(uin, uid);
          return uin;
        }
      }
    } catch {
      // ignore
    }
    return 0;
  }

  private async emitPendingGroupRequests(notifies: any[]): Promise<void> {
    for (const notify of notifies ?? []) {
      const seq = String(notify?.seq ?? '');
      if (!seq || this.groupReqEmitted.has(seq)) continue;
      const kind = this.groupRequestKind(notify);
      if (!kind) continue;
      this.groupReqEmitted.add(seq);
      const actorUid = String((kind === 'invite' ? notify.user2?.uid : notify.user1?.uid) ?? '');
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: this.selfId,
        post_type: 'request',
        request_type: 'group',
        sub_type: kind,
        group_id: Number(notify.group?.groupCode ?? 0) || 0,
        user_id: await this.uinOfUid(actorUid),
        comment: String(notify.postscript ?? ''),
        flag: seq,
      } as OneBotEvent);
    }
  }

  private async emitFriendRequestsFromArgs(args: any[]): Promise<void> {
    let requests: any[] = [];
    for (const arg of args) {
      if (Array.isArray(arg)) requests = arg;
      else if (Array.isArray(arg?.buddyReqs)) requests = arg.buddyReqs;
    }
    if (requests.length === 0) {
      try {
        requests = this.extractBuddyReqs(await this.buddyService()?.getBuddyReq?.());
      } catch {
        requests = [];
      }
    }
    for (const req of requests) {
      if (!req?.friendUid) continue;
      const reqTime = Number(req.reqTime ?? 0);
      const key = `${req.friendUid}:${reqTime}`;
      if (this.friendReqSeen.has(key)) continue;
      this.friendReqSeen.add(key);
      this.pendingFriendRequests.set(String(reqTime), req);
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: this.selfId,
        post_type: 'request',
        request_type: 'friend',
        user_id: await this.uinOfUid(String(req.friendUid)),
        comment: String(req.extWords ?? ''),
        flag: String(reqTime),
      } as OneBotEvent);
    }
  }

  private likeService(): any {
    const session = this.session as any;
    try {
      return typeof session?.getProfileLikeService === 'function' ? session.getProfileLikeService() : undefined;
    } catch {
      return undefined;
    }
  }

  private richMediaService(): any {
    const session = this.session as any;
    try {
      return typeof session?.getRichMediaService === 'function' ? session.getRichMediaService() : undefined;
    } catch {
      return undefined;
    }
  }

  private async sendLike(params: BackendActionParams): Promise<null> {
    const userId = requiredId(params.user_id, 'user_id');
    const rawTimes = Number(params.times ?? 10);
    const total = Number.isFinite(rawTimes) ? Math.trunc(rawTimes) : 10;
    if (total < 1) throw ActionError.badRequest('times 必须是正整数');
    const uid = this.uinToUid.get(userId) || (await this.resolveUid(userId));
    if (!uid) throw ActionError.notFound(`无法解析 QQ ${userId} 对应的 uid（仅支持好友或已缓存的群成员）`);
    const service = this.likeService();
    const like = service?.setBuddyProfileLike;
    if (typeof like !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 setBuddyProfileLike');
    const result: any = await like.call(service, {
      friendUid: uid,
      sourceId: 71,
      doLikeCount: total,
      doLikeTollCount: 0,
    });
    assertResult(result, '点赞失败');
    return null;
  }

  /** 从 wrapper 的 ECDH 服务或 session 兜底里找可用的 OIDB 发送服务。 */
  private resolveEcdhService(): any {
    const engine = (() => {
      try {
        const cls = this.wrapper?.NodeIQQNTWrapperEngine;
        return cls?.get?.() ?? cls;
      } catch {
        return undefined;
      }
    })();
    for (const holder of [engine, this.session]) {
      try {
        if (typeof holder?.getECDHService === 'function') {
          const service = holder.getECDHService();
          if (service) return service;
        }
      } catch {
        // 继续尝试下一个候选
      }
    }
    return undefined;
  }

  /** sendSsoCmdReqByContend 的返回值在不同 QQNT 版本里可能是 Buffer，也可能包在 rspbuffer 字段里。 */
  private extractSsoResponse(result: any, commandName: string): Buffer {
    if (result === undefined || result === null) return Buffer.alloc(0);
    const toBuffer = (value: any): Buffer | undefined => {
      if (Buffer.isBuffer(value)) return value;
      if (value instanceof Uint8Array) return Buffer.from(value);
      if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
      if (Array.isArray(value)) return Buffer.from(value);
      if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
        return Buffer.from(value.data);
      }
      return undefined;
    };
    const direct = toBuffer(result);
    if (direct) return direct;
    if (typeof result === 'object') {
      for (const key of ['rspbuffer', 'rspBuffer', 'response', 'data', 'buffer', 'body']) {
        const nested = toBuffer(result[key]);
        if (nested) return nested;
      }
      const keys = Object.keys(result).slice(0, 8).join(',');
      this.logger.warn(`无法识别的 OIDB 响应对象（${commandName}）：keys=${keys}`);
    }
    return Buffer.alloc(0);
  }

  /**
   * 发送 OIDB 请求。
   *
   * 首选 MsgService.sendSsoCmdReqByContend：这是 NapCat 在 QQNT 3.2.x 上发送
   * poke / 群头衔等请求实际走的原始 SSO 通道（cmd 字符串 + OIDB protobuf 信封 Buffer）。
   * wrapper 虽然暴露了 ECDH 服务，但 session / engine 上的 ECDH 方法均没有可用调用样例，
   * 仅在原始 SSO 通道缺失时作为实验性兜底。
   */
  private async sendOidb(
    command: number,
    subCommand: number,
    body: Uint8Array,
    isUid = false,
    waitForResponse = true,
  ): Promise<Buffer> {
    const envelope = encodeOidbEnvelope(command, subCommand, body, isUid);
    const commandName = `OidbSvcTrpcTcp.0x${command.toString(16).toUpperCase()}_${subCommand}`;
    const service = this.msgService();
    const ssoSend = service?.sendSsoCmdReqByContend;
    if (typeof ssoSend === 'function') {
      let pending: Promise<any>;
      try {
        pending = Promise.resolve(ssoSend.call(service, commandName, Buffer.from(envelope)));
      } catch (error) {
        this.logger.warn(`sendSsoCmdReqByContend ${commandName} 同步失败：${(error as Error).message}`);
        pending = Promise.reject(error);
      }
      try {
        let result: any;
        if (waitForResponse) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            result = await Promise.race([
              pending,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('等待 OIDB 响应超时')), 12000);
                timer.unref?.();
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        } else {
          // 戳一戳这类动作 NapCat 本身也不等待回包；这里最多等 800ms 让真正的失败暴露出来。
          let timer: ReturnType<typeof setTimeout> | undefined;
          const quick = await Promise.race([
            pending.then(value => ({ value })),
            new Promise<undefined>(resolve => {
              timer = setTimeout(() => resolve(undefined), 800);
              timer.unref?.();
            }),
          ]);
          if (timer) clearTimeout(timer);
          if (quick === undefined) {
            pending.catch(error => this.logger.warn(`sendSsoCmdReqByContend ${commandName} 后续返回异常：${(error as Error).message}`));
            this.logger.debug(`sendSsoCmdReqByContend ${commandName} 已发出（未在 800ms 内回包）`);
            return Buffer.alloc(0);
          }
          result = quick.value;
        }
        const bytes = this.extractSsoResponse(result, commandName);
        this.logger.debug(`sendSsoCmdReqByContend ${commandName} 返回 ${bytes.length} 字节`);
        if (bytes.length > 0) {
          let fields: Map<number, DecodedField[]>;
          try {
            fields = decodeProto(bytes);
          } catch {
            fields = new Map();
          }
          const errorCode = Number(protoUint(fields, 3) ?? 0n);
          if (Number.isFinite(errorCode) && errorCode !== 0) {
            throw ActionError.internal(`QQNT 返回 OIDB 错误 ${errorCode}：${protoString(fields, 5)}`.trim());
          }
        }
        return bytes;
      } catch (error) {
        if (error instanceof ActionError) throw error;
        this.logger.warn(`sendSsoCmdReqByContend ${commandName} 失败：${(error as Error).message}`);
      }
    }

    // 实验性兜底：通过 wrapper.NodeIQQNTWrapperEngine.get().getECDHService() 发 OIDB。
    // 说明：这两个方法的参数编码没有参考实现可验证，失败时按实验性能力返回 1404。
    const ecdh = this.resolveEcdhService();
    const sendOidbRequest = ecdh?.sendOIDBRequestV2 ?? ecdh?.sendOIDBRequest;
    if (typeof sendOidbRequest !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有可用的 OIDB 通道，该接口仅实验性支持');
    }
    let response: any;
    try {
      response = await sendOidbRequest.call(ecdh, command, 0, subCommand, envelope.toString('base64'), Buffer.alloc(0));
    } catch (error) {
      throw ActionError.unsupported(`当前 QQNT 未接受该 OIDB 请求（${(error as Error).message}），该接口仅实验性支持`);
    }
    const bytes = this.extractSsoResponse(response, commandName);
    if (bytes.length > 0) {
      try {
        const fields = decodeProto(bytes);
        const errorCode = Number(protoUint(fields, 3) ?? 0n);
        if (Number.isFinite(errorCode) && errorCode !== 0) {
          throw ActionError.internal(`QQNT 返回 OIDB 错误 ${errorCode}：${protoString(fields, 5)}`);
        }
      } catch (error) {
        if (error instanceof ActionError) throw error;
      }
    }
    return bytes;
  }

  private async sendPoke(action: string, params: BackendActionParams): Promise<Record<string, unknown>> {
    const hasGroup = params.group_id !== undefined && params.group_id !== null && String(params.group_id) !== '';
    const isGroup = action === 'group_poke' ? true : action === 'friend_poke' ? false : hasGroup;
    let targetUin: number;
    let groupUin = 0;
    let friendUin = 0;
    if (isGroup) {
      groupUin = requiredId(params.group_id, 'group_id');
      targetUin = requiredId(params.target_id ?? params.user_id, 'target_id');
    } else {
      const peerUin = requiredId(params.user_id ?? params.target_id, 'user_id');
      targetUin = params.target_id !== undefined && params.target_id !== null && String(params.target_id) !== ''
        ? requiredId(params.target_id, 'target_id')
        : peerUin;
      friendUin = peerUin;
    }
    // QQNT 3.2.36 起 wrapper 原生提供 msgService.sendNudge(contact, targetUin, aioUin)，
    // 绕开各版本下并不存在的 ECDH/OIDB 通道。两个 uin 以十进制字符串传入，避免 NAPI int32 溢出。
    const service = this.msgService();
    const sendNudge = service?.sendNudge;
    if (typeof sendNudge === 'function') {
      const peerUid = isGroup ? String(groupUin) : await this.resolveUid(friendUin);
      if (!peerUid) throw ActionError.notFound(`无法解析 QQ ${friendUin} 对应的 uid`);
      const contact = { chatType: isGroup ? 2 : 1, peerUid, guildId: '' };
      const aioUin = isGroup ? groupUin : friendUin;
      this.logger.info(`sendNudge(${action}): peer=${contact.peerUid} target=${targetUin} aio=${aioUin}`);
      try {
        const result: any = await sendNudge.call(service, contact, String(targetUin), String(aioUin));
        assertResult(result, '戳一戳失败');
      } catch (error) {
        if (error instanceof ActionError) throw error;
        throw ActionError.internal(`戳一戳失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return {};
    }
    // 旧版 QQNT 没有 sendNudge 时退回实验性 OIDB 0xED3/1（仅在恰好有可用 ECDH 通道的环境下可能生效）。
    await this.sendOidb(0xed3, 1, pb(
      pUint(1, targetUin),
      pUint(2, groupUin),
      pUint(5, friendUin),
      pUint(6, 0),
    ), false, false);
    return {};
  }

  private async setGroupSpecialTitle(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const userId = requiredId(params.user_id, 'user_id');
    const title = typeof params.special_title === 'string' ? params.special_title : '';
    const member = await this.requireMember(groupId, userId);
    await this.sendOidb(0x8fc, 2, pb(
      pUint(1, groupId),
      pBytes(2, pb(
        pBytes(1, member.uid),
        pBytes(5, title),
        pInt32(6, -1),
      )),
    ), true);
    return {};
  }

  private async setGroupAnonymous(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const enable = params.enable === true || params.enable === 'true' || params.enable === 1 || params.enable === '1';
    const service = this.msgService();
    const fn = service?.switchAnonymousChat;
    if (typeof fn !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 switchAnonymousChat，匿名聊天仅实验性支持');
    }
    let result: any;
    try {
      result = await fn.call(service, String(groupId), enable);
    } catch (error) {
      throw ActionError.unsupported(`当前 QQNT 未接受 switchAnonymousChat（${(error as Error).message}），该接口仅实验性支持`);
    }
    assertResult(result, enable ? '开启匿名聊天失败' : '关闭匿名聊天失败');
    return {};
  }

  private async setFriendRemark(params: BackendActionParams): Promise<Record<string, unknown>> {
    const userId = requiredId(params.user_id, 'user_id');
    const remark = typeof params.remark === 'string' ? params.remark : '';
    const uid = this.uinToUid.get(userId) || (await this.resolveUid(userId));
    if (!uid) throw ActionError.notFound(`无法解析 QQ ${userId} 对应的 uid`);
    const service = this.buddyService();
    const fn = service?.setBuddyRemark;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 setBuddyRemark');
    const result = await fn.call(service, { uid, remark });
    assertResult(result, '设置好友备注失败');
    await this.loadFriends(true);
    const cached = this.friends.get(userId);
    if (cached) {
      (cached as { remark?: string }).remark = remark;
    }
    return {};
  }

  private async setGroupRemark(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const remark = typeof params.remark === 'string' ? params.remark : '';
    const service = this.groupService();
    const fn = service?.modifyGroupRemark;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 modifyGroupRemark');
    const result = await fn.call(service, String(groupId), remark);
    assertResult(result, '设置群备注失败');
    const cached = this.groups.get(groupId);
    if (cached) {
      cached.remarkName = remark || undefined;
    } else {
      await this.refreshGroups(2000);
      const loaded = this.groups.get(groupId);
      if (loaded) loaded.remarkName = remark || undefined;
    }
    return {};
  }

  private extractBuddyReqs(result: any): any[] {
    if (Array.isArray(result)) return result;
    if (Array.isArray(result?.buddyReqs)) return result.buddyReqs;
    if (Array.isArray(result?.reqs)) return result.reqs;
    if (Array.isArray(result?.data?.buddyReqs)) return result.data.buddyReqs;
    return [];
  }

  private friendRequestView(req: any): Record<string, unknown> {
    return {
      user_id: this.resolveUin(String(req.friendUid ?? '')) || 0,
      nickname: String(req.nickName ?? req.nick ?? ''),
      flag: String(req.reqTime ?? ''),
      comment: String(req.extWords ?? ''),
      source: String(req.source ?? ''),
    };
  }

  private handleFriendRequests(requests: any[], emitEvents: boolean): void {
    for (const req of requests ?? []) {
      if (!req?.friendUid) continue;
      const reqTime = Number(req.reqTime ?? 0);
      const key = `${req.friendUid}:${reqTime}`;
      if (this.friendReqSeen.has(key)) continue;
      this.friendReqSeen.add(key);
      this.pendingFriendRequests.set(String(reqTime), req);
      if (!emitEvents) continue;
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: this.selfId,
        post_type: 'request',
        request_type: 'friend',
        user_id: this.resolveUin(String(req.friendUid)) || 0,
        comment: String(req.extWords ?? ''),
        flag: String(reqTime),
      } as OneBotEvent);
    }
  }

  private async getFriendAddRequests(): Promise<Record<string, unknown>> {
    let requests: any[] = [];
    try {
      const result = await this.buddyService()?.getBuddyReq?.();
      requests = this.extractBuddyReqs(result);
    } catch (error) {
      this.logger.debug(`getBuddyReq 失败：${(error as Error).message}`);
    }
    this.handleFriendRequests(requests, false);
    return {
      requests: requests.map(req => this.friendRequestView(req)),
    };
  }

  private async setFriendAddRequest(params: BackendActionParams): Promise<Record<string, unknown>> {
    const flag = String(params.flag ?? '').trim();
    if (!flag) throw ActionError.badRequest('flag 不能为空');
    const approve = params.approve === true || params.approve === 'true' || params.approve === 1 || params.approve === '1';
    const remark = typeof params.remark === 'string' ? params.remark : '';
    const service = this.buddyService();
    if (typeof service?.approvalFriendRequest !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 approvalFriendRequest');
    }
    let req: any = this.pendingFriendRequests.get(flag);
    if (!req) {
      try {
        const list = this.extractBuddyReqs(await service.getBuddyReq?.());
        req = list.find(item => String(item.reqTime) === flag);
      } catch {
        req = undefined;
      }
    }
    let uid = String(req?.friendUid ?? '');
    if (!uid) {
      const asUin = Number(flag);
      if (Number.isFinite(asUin) && asUin > 0) uid = await this.resolveUid(asUin);
    }
    if (!uid) throw ActionError.badRequest(`无法根据 flag=${flag} 找到好友请求；请先通过 get_friend_add_request 获取最新 flag`);
    const reqTime = Number(req?.reqTime ?? (Number(flag) || 0));
    const result = await service.approvalFriendRequest({ friendUid: uid, reqTime, accept: approve });
    assertResult(result, approve ? '同意好友请求失败' : '拒绝好友请求失败');
    if (approve && remark && typeof service.setBuddyRemark === 'function') {
      try {
        const remarkResult = await service.setBuddyRemark({ uid, remark });
        assertResult(remarkResult, '设置好友备注失败');
      } catch (error) {
        this.logger.warn(`好友已同意，但设置备注失败：${(error as Error).message}`);
      }
    }
    this.pendingFriendRequests.delete(flag);
    return {};
  }

  /** 从 onGroupNotifiesUpdated(_, notifies) / getSingleScreenNotifies 的返回中拆出通知数组。 */
  private extractNotifies(args: any[]): any[] {
    for (const arg of args) {
      if (Array.isArray(arg) && arg.some(item => item && typeof item === 'object' && item.seq !== undefined)) return arg;
    }
    for (const arg of args) {
      if (arg && typeof arg === 'object') {
        if (Array.isArray(arg.notifies)) return arg.notifies;
        if (Array.isArray(arg.data?.notifies)) return arg.data.notifies;
      }
    }
    return [];
  }

  private groupRequestKind(notify: any): 'add' | 'invite' | undefined {
    if (Number(notify?.status ?? 1) !== 1) return undefined;
    const type = Number(notify?.type ?? 0);
    if (type === 7 || type === 5) return 'add';
    if (type === 1) return 'invite';
    return undefined;
  }

  private handleGroupNotifies(notifies: any[], emitEvents: boolean): void {
    for (const notify of notifies ?? []) {
      const seq = String(notify?.seq ?? '');
      if (!seq) continue;
      const kind = this.groupRequestKind(notify);
      if (!kind) continue;
      const key = `${seq}:${notify.type}`;
      if (this.groupReqSeen.has(key)) continue;
      this.groupReqSeen.add(key);
      this.pendingGroupRequests.set(seq, notify);
      if (!emitEvents) continue;
      // type 1（群成员邀请我加群）：user2 是邀请人；type 5/7：user1 是申请人 / 邀请人。
      const actorUid = String((kind === 'invite' ? notify.user2?.uid : notify.user1?.uid) ?? '');
      this.emit({
        time: Math.floor(Date.now() / 1000),
        self_id: this.selfId,
        post_type: 'request',
        request_type: 'group',
        sub_type: kind,
        group_id: Number(notify.group?.groupCode ?? 0) || 0,
        user_id: this.resolveUin(actorUid) || 0,
        comment: String(notify.postscript ?? ''),
        flag: seq,
      } as OneBotEvent);
    }
  }

  private async getGroupAddRequests(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = Number(params.group_id ?? 0) || undefined;
    const all = [...this.pendingGroupRequests.values()].filter(item => item?.status === 1 && this.groupRequestKind(item));
    const filtered = groupId ? all.filter(item => Number(item.group?.groupCode ?? 0) === groupId) : all;
    return {
      requests: filtered.map(notify => ({
        request_id: Number(notify.seq) || 0,
        group_id: Number(notify.group?.groupCode ?? 0) || 0,
        group_name: String(notify.group?.groupName ?? ''),
        user_id: this.resolveUin(String(notify.user1?.uid ?? '')) || 0,
        nickname: String(notify.user1?.nickName ?? ''),
        flag: String(notify.seq),
        sub_type: this.groupRequestKind(notify) ?? 'add',
        comment: String(notify.postscript ?? ''),
      })),
    };
  }

  private async getGroupIgnoreRequests(): Promise<Record<string, unknown>> {
    const service = this.groupService();
    const fn = service?.getSingleScreenNotifies;
    if (typeof fn !== 'function') return { requests: [] };
    let result: any;
    try {
      result = await fn.call(service, true, '', 100);
    } catch (error) {
      this.logger.debug(`getSingleScreenNotifies 失败：${(error as Error).message}`);
      return { requests: [] };
    }
    const notifies = this.extractNotifies([result]);
    return {
      requests: notifies.map(notify => ({
        request_id: Number(notify.seq) || 0,
        group_id: Number(notify.group?.groupCode ?? 0) || 0,
        group_name: String(notify.group?.groupName ?? ''),
        user_id: this.resolveUin(String(notify.user2?.uid ?? notify.user1?.uid ?? '')) || 0,
        nickname: String(notify.user2?.nickName ?? notify.user1?.nickName ?? ''),
        flag: String(notify.seq),
        sub_type: this.groupRequestKind(notify) ?? 'add',
        comment: String(notify.postscript ?? ''),
      })),
    };
  }

  private async getGroupSystemMsg(): Promise<Record<string, unknown>> {
    const pending = [...this.pendingGroupRequests.values()];
    const joinRequests: Record<string, unknown>[] = [];
    const invitedRequests: Record<string, unknown>[] = [];
    for (const notify of pending) {
      const kind = this.groupRequestKind(notify);
      if (!kind) continue;
      const groupId = Number(notify.group?.groupCode ?? 0) || 0;
      const invitorUin = this.resolveUin(String(notify.user2?.uid ?? '')) || 0;
      if (kind === 'add') {
        joinRequests.push({
          request_id: Number(notify.seq) || 0,
          invitor_uin: invitorUin,
          invitor_nick: String(notify.user2?.nickName ?? ''),
          group_id: groupId,
          group_name: String(notify.group?.groupName ?? ''),
          checked: false,
          actor: 0,
        });
      } else {
        invitedRequests.push({
          request_id: Number(notify.seq) || 0,
          invitor_uin: invitorUin,
          invitor_nick: String(notify.user2?.nickName ?? ''),
          group_id: groupId,
          group_name: String(notify.group?.groupName ?? ''),
          checked: false,
        });
      }
    }
    return {
      invitation_list: [],
      invited_requests: invitedRequests,
      join_requests: joinRequests,
    };
  }

  private async setGroupAddRequest(params: BackendActionParams): Promise<Record<string, unknown>> {
    const flag = String(params.flag ?? '').trim();
    if (!flag) throw ActionError.badRequest('flag 不能为空');
    const approve = params.approve === true || params.approve === 'true' || params.approve === 1 || params.approve === '1';
    const reason = typeof params.reason === 'string' ? params.reason : '';
    const service = this.groupService();
    if (typeof service?.operateSysNotify !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 operateSysNotify');
    }
    let notify: any = this.pendingGroupRequests.get(flag);
    let doubt = false;
    if (!notify) {
      // 未在缓存中的通知（例如插件启动前就有）：向 QQ 查询待处理列表。
      for (const candidate of [false, true]) {
        try {
          const result = await service.getSingleScreenNotifies?.(candidate, '', 100);
          const list = this.extractNotifies([result]);
          this.handleGroupNotifies(list, false);
          const found = list.find(item => String(item.seq) === flag);
          if (found) {
            notify = found;
            doubt = candidate;
            break;
          }
        } catch (error) {
          this.logger.debug(`查询群通知失败：${(error as Error).message}`);
        }
      }
    }
    if (!notify) {
      const groupId = Number(params.group_id ?? 0);
      if (!Number.isFinite(groupId) || groupId <= 0) {
        throw ActionError.badRequest(`无法根据 flag=${flag} 找到群通知；请先通过 get_group_add_request 获取最新 flag`);
      }
      notify = { seq: flag, type: 7, group: { groupCode: String(Math.trunc(groupId)) }, postscript: '' };
    }
    const result = await service.operateSysNotify(doubt, {
      operateType: approve ? 1 : 2,
      targetMsg: {
        seq: String(notify.seq),
        type: Number(notify.type ?? 7),
        groupCode: String(notify.group?.groupCode ?? params.group_id ?? ''),
        postscript: reason || ' ',
      },
    });
    assertResult(result, approve ? '同意加群请求失败' : '拒绝加群请求失败');
    this.pendingGroupRequests.delete(flag);
    return {};
  }

  private resolveActionMessage(params: BackendActionParams, needPeer = false): { raw?: RawMessage; peer?: { chatType: number; peerUid: string; guildId: string }; msgId: string } {
    const idValue = requiredId(params.message_id, 'message_id');
    let raw = this.messages.get(idValue);
    const msgId = raw?.msgId ?? this.ids.toInternal(idValue) ?? '';
    let peer = raw ? { chatType: raw.chatType, peerUid: raw.peerUid, guildId: '' } : this.messagePeers.get(idValue);
    if (!raw && msgId) {
      for (const item of this.messages.values()) {
        if (item.msgId === msgId) {
          raw = item;
          peer = { chatType: item.chatType, peerUid: item.peerUid, guildId: '' };
          break;
        }
      }
    }
    if (!msgId) throw ActionError.notFound(`消息 ${idValue} 不在缓存中`);
    if (needPeer && !peer) throw ActionError.badRequest(`消息 ${idValue} 所属会话未知，无法执行该操作`);
    return { raw, peer, msgId };
  }

  /**
   * 解析 action 指向的消息，并用 `getMsgsByMsgId` 刷新一份权威 raw。
   * 发送事件的早期快照可能缺少 msgSeq/peerUid，表情回应等接口必须拿最新 msgSeq。
   */
  private async resolveActionMessageFresh(params: BackendActionParams): Promise<{ raw?: RawMessage; peer?: { chatType: number; peerUid: string; guildId: string }; msgId: string }> {
    const resolved = this.resolveActionMessage(params, true);
    let raw = resolved.raw;
    const service = this.msgService();
    const staleMsgId = raw?.msgId;
    if (staleMsgId && resolved.peer && typeof service?.getMsgsByMsgId === 'function') {
      try {
        const result: any = await service.getMsgsByMsgId(resolved.peer, [staleMsgId]);
        const fresh = Array.isArray(result?.msgList) ? result.msgList.find((item: RawMessage) => item?.msgId === staleMsgId) : undefined;
        if (fresh) {
          raw = fresh;
          this.register(fresh);
        }
      } catch (error) {
        this.logger.debug(`getMsgsByMsgId 刷新 ${staleMsgId} 失败：${(error as Error).message}`);
      }
    }
    return { ...resolved, raw };
  }

  private async setMsgEmojiLike(params: BackendActionParams): Promise<Record<string, unknown>> {
    const { raw, peer } = await this.resolveActionMessageFresh(params);
    if (!raw?.msgSeq) throw ActionError.notFound(`消息 ${String(params.message_id ?? '')} 不在缓存中`);
    if (!peer) throw ActionError.badRequest(`消息 ${String(params.message_id ?? '')} 所属会话未知`);
    const emojiId = String(params.emoji_id ?? params.emoji ?? '').trim();
    if (!emojiId) throw ActionError.badRequest('emoji_id 不能为空');
    const emojiType = String(params.emoji_type ?? (emojiId.length > 3 ? '2' : '1'));
    const set = params.set === undefined ? true : (params.set === true || params.set === 'true' || params.set === 1 || params.set === '1');
    const service = this.msgService();
    if (typeof service?.setMsgEmojiLikes !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 setMsgEmojiLikes');
    }
    // 第二个参数是消息 seq（字符串），不是 msgId。
    const result = await service.setMsgEmojiLikes(peer, String(raw.msgSeq), emojiId, emojiType, set);
    assertResult(result, set ? '表情回应失败' : '取消表情回应失败');
    return {};
  }

  private async getEmojiLikes(params: BackendActionParams): Promise<Record<string, unknown>> {
    const { raw, peer } = await this.resolveActionMessageFresh(params);
    if (!raw?.msgSeq) throw ActionError.notFound(`消息 ${String(params.message_id ?? '')} 不在缓存中`);
    if (!peer) throw ActionError.badRequest(`消息 ${String(params.message_id ?? '')} 所属会话未知`);
    const emojiId = String(params.emoji_id ?? params.emoji ?? '').trim();
    if (!emojiId) throw ActionError.badRequest('emoji_id 不能为空');
    const emojiType = String(params.emoji_type ?? (emojiId.length > 3 ? '2' : '1'));
    const count = Math.max(1, Math.min(100, Number(params.count) || 20));
    const service = this.msgService();
    if (typeof service?.getMsgEmojiLikesList !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 getMsgEmojiLikesList');
    }
    // wrapper 是 7 个参数：(peer, msgSeq, emojiId, emojiType, cookie, bForward, number)。
    const result: any = await service.getMsgEmojiLikesList(peer, String(raw.msgSeq), emojiId, emojiType, '', false, count);
    const rawList: any[] = Array.isArray(result?.emojiLikesList)
      ? result.emojiLikesList
      : Array.isArray(result?.result?.emojiLikesList)
        ? result.result.emojiLikesList
        : Array.isArray(result?.userList)
          ? result.userList
          : Array.isArray(result?.likes)
            ? result.likes
            : [];
    const userLikes: Record<string, unknown>[] = [];
    for (const item of rawList) {
      const uid = typeof item === 'string' ? item : String(item?.uid ?? item?.userUid ?? '');
      const tinyId = Number(item?.tinyId ?? item?.uin ?? 0);
      userLikes.push({
        user_id: (Number.isFinite(tinyId) ? tinyId : 0) || (uid ? this.resolveUin(uid) : 0) || 0,
        nickname: String(item?.nickName ?? item?.nick ?? item?.nickname ?? ''),
      });
    }
    return { emoji_id: emojiId, emoji_likes: userLikes, count: userLikes.length };
  }

  private async markAsRead(params: BackendActionParams): Promise<Record<string, unknown>> {
    let raw: RawMessage | undefined;
    let peer: { chatType: number; peerUid: string; guildId: string } | undefined;
    if (params.message_id !== undefined && params.message_id !== null && String(params.message_id) !== '') {
      const resolved = this.resolveActionMessage(params, false);
      raw = resolved.raw;
      peer = resolved.peer;
    }
    if (!peer) {
      if (params.group_id !== undefined && params.group_id !== null) {
        peer = { chatType: 2, peerUid: String(requiredId(params.group_id, 'group_id')), guildId: '' };
      } else if (params.user_id !== undefined && params.user_id !== null) {
        const uid = (await this.resolveUid(requiredId(params.user_id, 'user_id'))) || '';
        peer = uid ? { chatType: 1, peerUid: uid, guildId: '' } : undefined;
      } else if (raw) {
        peer = { chatType: raw.chatType, peerUid: raw.peerUid, guildId: '' };
      }
    }
    if (!peer) throw ActionError.badRequest('需要 message_id 或 group_id / user_id');
    const service = this.msgService();
    if (typeof service?.setMsgRead !== 'function') {
      throw ActionError.unsupported('当前 QQNT 版本没有 setMsgRead');
    }
    const result = await service.setMsgRead(peer);
    assertResult(result, '标记已读失败');
    return {};
  }

  private selfPeer(): { chatType: number; peerUid: string; guildId: string } {
    return { chatType: 1, peerUid: this.selfUid, guildId: '' };
  }

  private async sendForward(action: string, params: BackendActionParams): Promise<Record<string, unknown>> {
    const nodes = params.messages;
    if (!Array.isArray(nodes) || nodes.length === 0) {
      throw ActionError.badRequest('messages 不能为空，且必须是 node 数组');
    }
    const isGroup = action === 'send_group_forward_msg'
      ? true
      : action === 'send_private_forward_msg'
        ? false
        : (params.group_id !== undefined && params.group_id !== null && String(params.group_id) !== '') || params.message_type === 'group';
    let dstPeer: { chatType: number; peerUid: string; guildId: string };
    if (isGroup) {
      dstPeer = { chatType: 2, peerUid: String(requiredId(params.group_id, 'group_id')), guildId: '' };
    } else {
      const userId = requiredId(params.user_id, 'user_id');
      const uid = (await this.resolveUid(userId)) || this.uinToUid.get(userId) || '';
      if (!uid) throw ActionError.notFound(`无法解析 QQ ${userId} 对应的 uid，可能不是好友`);
      dstPeer = { chatType: 1, peerUid: uid, guildId: '' };
    }
    const service = this.msgService();
    const canMulti = typeof service?.multiForwardMsgWithComment === 'function' || typeof service?.multiForwardMsg === 'function';
    if (typeof service?.sendMsg !== 'function' || !canMulti) {
      throw ActionError.unsupported('当前 QQNT 版本没有 sendMsg/multiForwardMsg，无法发送合并转发');
    }
    const selfPeer = this.selfPeer();
    const ctx = this.context();
    const msgIds: string[] = [];
    for (const rawNode of nodes) {
      const node: any = rawNode && rawNode.type === 'node' && rawNode.data ? rawNode.data : rawNode;
      if (!node || typeof node !== 'object') throw ActionError.badRequest('node 格式不正确');
      let content = node.content ?? node.message;
      if (typeof content === 'string') {
        if (/\[CQ:/.test(content)) {
          throw ActionError.unsupported('合并转发节点内的 CQ 码字符串暂不支持；请改用消息段数组');
        }
        content = content ? [{ type: 'text', data: { text: content } }] : [];
      }
      if (!Array.isArray(content) || content.length === 0) {
        throw ActionError.badRequest('每个 node 必须包含非空的 content');
      }
      if (content.some((segment: any) => segment?.type === 'node')) {
        throw ActionError.unsupported('暂不支持嵌套 node（合并转发套合并转发）');
      }
      const elements = await messageToElements(content as MessageSegment[], { ...ctx, media: this.mediaHooks() });
      // 节点先作为普通 C2C 消息发给自己，push 回来的原始消息才带真实 msgId。
      let sent: RawMessage;
      try {
        sent = await this.dispatchElements({ ...selfPeer }, elements);
      } catch (error) {
        throw ActionError.internal(`合并转发节点发送失败：${(error as Error).message}`);
      }
      const msgId = String(sent?.msgId ?? '');
      if (!msgId) throw ActionError.internal('合并转发节点已发送但未拿到 msgId，无法组装合并转发');
      msgIds.push(msgId);
    }
    // 成品合并转发消息的 msgId 也只能从推送里拿。NapCat 实际走
    // multiForwardMsgWithComment(msgInfos, srcPeer, dstPeer, [], new Map())，
    // 并等待 onMsgInfoListUpdate 推回一条 dstPeer 下、自己发送、含 com.tencent.multimsg 的 RawMessage。
    const isForwardRaw = (raw: RawMessage): boolean => Boolean(
      raw?.elements?.some(element => (element as any)?.multiForwardMsgElement
        || String((element as any)?.arkElement?.bytesData ?? '').includes('com.tencent.multimsg')),
    );
    const forwarded = this.waitForMessage(
      raw => String(raw.peerUid) === dstPeer.peerUid
        && (Number(raw.senderUin) === this.selfId || (Boolean(this.selfUid) && raw.senderUid === this.selfUid))
        && isForwardRaw(raw),
      20_000,
      '合并转发发送超时：QQ 没有回传合并转发消息',
    );
    // 等待方稍后才 await；先挂一个 catch 防止 multiForwardMsg 抛错时出现未处理拒绝。
    forwarded.catch(() => undefined);
    let result: any;
    try {
      if (typeof service.multiForwardMsgWithComment === 'function') {
        const msgInfos = msgIds.map(id => ({ msgId: id, senderShowName: this.selfNick || '我' }));
        result = await service.multiForwardMsgWithComment(msgInfos, selfPeer, dstPeer, [], new Map());
      } else {
        result = await service.multiForwardMsg(dstPeer, selfPeer, msgIds);
      }
    } catch (error) {
      throw ActionError.internal(`合并转发发送失败：${(error as Error).message}`);
    }
    const retCode = result?.result;
    if (typeof retCode === 'number' && retCode !== 0) {
      throw ActionError.internal(`合并转发发送失败：${result?.errMsg || `错误码 ${retCode}`}`);
    }
    let raw: RawMessage | undefined = result?.msgId ? (result as RawMessage) : undefined;
    if (!raw) {
      try {
        raw = await forwarded;
      } catch (error) {
        throw ActionError.internal((error as Error).message);
      }
    }
    if (!raw?.msgId) throw ActionError.internal('合并转发已发送但未拿到 msgId');
    this.register(raw);
    // 与 mock / OneBot 约定一致：合并转发发送成功也产生 message_sent 事件。
    try {
      this.emit(rawToEvent(raw, this.context(), 'message_sent'));
    } catch (error) {
      this.logger.warn(`合并转发 message_sent 事件构造失败：${(error as Error).message}`);
    }
    const forwardId = String(raw.msgId);
    return { message_id: this.ids.toOneBot(forwardId), forward_id: forwardId };
  }

  private async getForwardMsg(params: BackendActionParams): Promise<Record<string, unknown>> {
    const forwardId = String(params.message_id ?? params.forward_id ?? params.id ?? '').trim();
    if (!forwardId) throw ActionError.badRequest('message_id 或 forward_id 不能为空');
    const oneBotId = Number(forwardId);
    let raw = Number.isFinite(oneBotId) ? this.messages.get(oneBotId) : undefined;
    const msgId = raw?.msgId ?? forwardId;
    let peer = raw ? { chatType: raw.chatType, peerUid: raw.peerUid, guildId: '' } : undefined;
    if (!peer) {
      for (const item of this.messages.values()) {
        if (item.msgId === msgId) {
          raw = item;
          peer = { chatType: item.chatType, peerUid: item.peerUid, guildId: '' };
          break;
        }
      }
    }
    const parent = raw?.elements?.find(element => element.multiForwardMsgElement || element.arkElement);
    const multi = parent?.multiForwardMsgElement;
    if (peer && typeof this.msgService()?.getMultiMsg === 'function') {
      try {
        const result: any = await this.msgService().getMultiMsg(peer, msgId, raw?.msgId ?? msgId);
        const list: RawMessage[] = Array.isArray(result?.msgList) ? result.msgList : [];
        if (list.length > 0) {
          return {
            messages: list.map(item => ({
              sender: {
                user_id: Number(item.senderUin ?? 0) || this.resolveUin(item.senderUid) || 0,
                nickname: item.sendRemarkName || item.sendNickName || '',
              },
              time: Number(item.msgTime ?? 0) || Math.floor(Date.now() / 1000),
              message: rawToMessageInfo(item, this.context()).message,
              raw_message: rawToMessageInfo(item, this.context()).raw_message,
              message_id: this.ids.toOneBot(item.msgId),
            })),
          };
        }
      } catch (error) {
        this.logger.debug(`getMultiMsg 失败：${(error as Error).message}`);
      }
    }
    // 无法向 QQ 拉取时，尝试使用已缓存的合并转发内容。
    if (multi?.xmlContent) {
      const parsed = parseForwardXml(String(multi.xmlContent));
      if (parsed.length > 0) return { messages: parsed };
    }
    throw ActionError.unsupported('无法展开该合并转发消息（消息不在缓存中，或 QQNT 的 getMultiMsg 不可用）');
  }

  private async cleanCache(): Promise<null> {
    const tempDir = path.join(os.tmpdir(), 'shadowdream-media');
    const dirs = [tempDir];
    const dataRoot = typeof process.env.QQ_DATA_ROOT === 'string' && process.env.QQ_DATA_ROOT.trim()
      ? process.env.QQ_DATA_ROOT.trim()
      : '';
    if (dataRoot) {
      for (const name of ['Pic', 'Ptt', 'Video', 'File', 'log']) {
        dirs.push(path.join(dataRoot, 'nt_qq', 'nt_data', name));
        dirs.push(path.join(dataRoot, 'nt_data', name));
      }
    }
    for (const dir of dirs) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        try {
          fs.unlinkSync(path.join(dir, entry.name));
        } catch {
          // 文件可能正被占用，跳过。
        }
      }
    }
    return null;
  }

  private async getGroupFileUrl(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const parsed = decodeGroupFileId(String(params.file_id ?? ''));
    const fileUuid = parsed ? String(parsed.fileUUID ?? '') : String(params.file_id ?? '');
    const busId = params.busid !== undefined ? Number(params.busid) : parsed ? Number(parsed.busId ?? 102) : 102;
    if (!fileUuid) throw ActionError.badRequest('file_id 不能为空');
    const body = pb(
      pUint(1, groupId),
      pUint(2, 7),
      pUint(3, Number.isFinite(busId) ? busId : 102),
      pBytes(4, fileUuid),
    );
    const response = await this.sendOidb(0x6d6, 2, body, true);
    const top = decodeProto(response);
    const download = protoBytes(top, 3);
    if (!download || download.length === 0) {
      throw ActionError.unsupported('QQNT 返回的群文件链接响应无法解析（实验性接口）');
    }
    const fields = decodeProto(download);
    const retCode = Number(protoUint(fields, 1) ?? 0n);
    if (retCode !== 0) {
      throw ActionError.internal(`获取群文件链接失败（错误码 ${retCode}）：${protoString(fields, 2)}`);
    }
    const host = protoString(fields, 5) || protoString(fields, 4);
    const hex = Buffer.from(protoBytes(fields, 6) ?? new Uint8Array()).toString('hex').toUpperCase();
    if (!host || !hex) throw ActionError.unsupported('QQNT 返回的群文件下载链接为空（实验性接口）');
    return { url: `https://${host}/ftn_handler/${hex}/?fname=${encodeURIComponent(fileUuid)}` };
  }

  private decodeGroupFileTarget(params: BackendActionParams): { fileUuid: string; busId: number } {
    const parsed = decodeGroupFileId(String(params.file_id ?? ''));
    let fileUuid = parsed ? String(parsed.fileUUID ?? '') : String(params.file_id ?? '');
    if (fileUuid.startsWith('sd:') || fileUuid.startsWith('{')) {
      throw ActionError.badRequest('无法解析 file_id，请使用 get_group_root_files / get_group_files_by_folder 返回的 file_id');
    }
    const busId = params.busid !== undefined ? Number(params.busid) : parsed ? Number(parsed.busId ?? 102) : 102;
    if (!fileUuid) throw ActionError.badRequest('file_id 不能为空');
    return { fileUuid, busId: Number.isFinite(busId) ? Math.trunc(busId) : 102 };
  }

  private async deleteGroupFile(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const { fileUuid, busId } = this.decodeGroupFileTarget(params);
    const service = this.richMediaService();
    const fn = service?.deleteGroupFile;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 deleteGroupFile');
    const result = await fn.call(service, String(groupId), [busId], [fileUuid]);
    assertResult(result, '删除群文件失败');
    return {};
  }

  private async createGroupFolder(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const name = String(params.name ?? params.folder_name ?? '').trim();
    if (!name) throw ActionError.badRequest('name 不能为空');
    const service = this.richMediaService();
    const fn = service?.createGroupFolder;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 createGroupFolder');
    const result: any = await fn.call(service, String(groupId), name);
    assertResult(result, '创建群文件夹失败');
    // 真机返回 `{ result: 0, resultWithGroupItem: { result: 0, groupItem: [{ folderId, folderName, ... }] } }`。
    const groupItem = result?.resultWithGroupItem?.groupItem
      ?? result?.groupItem
      ?? result?.data?.resultWithGroupItem?.groupItem;
    const item = Array.isArray(groupItem) ? groupItem[0] : undefined;
    const inner = result?.resultWithGroupItem?.result;
    if (inner && typeof inner === 'object' && typeof (inner as { retCode?: number }).retCode === 'number' && (inner as { retCode: number }).retCode !== 0) {
      throw ActionError.internal(`创建群文件夹失败：${(inner as { retMsg?: string }).retMsg || `错误码 ${(inner as { retCode: number }).retCode}`}`);
    }
    let folderId = String(item?.folderInfo?.folderId ?? item?.folderId ?? item?.folder_id ?? item?.folder?.folderId ?? result?.resultWithGroupItem?.folderId ?? result?.folderId ?? result?.data?.folderId ?? '');
    if (!folderId) {
      // 极少数版本回包不带 folderId：从根目录列表按名字反查。
      try {
        await new Promise(resolve => setTimeout(resolve, 500));
        const listed: any = await this.listGroupFiles({ group_id: groupId }, false);
        const hit = (listed.folders as Array<Record<string, unknown>> | undefined)?.find(folder => folder.folder_name === name || folder.folder === name);
        if (hit) folderId = String(hit.folder_id ?? '');
      } catch (error) {
        this.logger.debug(`创建群文件夹后反查 folder_id 失败：${(error as Error).message}`);
      }
    }
    return { folder_id: String(folderId ?? '') };
  }

  private async deleteGroupFolder(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const folderId = String(params.folder_id ?? '').trim();
    if (!folderId) throw ActionError.badRequest('folder_id 不能为空');
    const service = this.richMediaService();
    const fn = service?.deleteGroupFolder;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 deleteGroupFolder');
    const result = await fn.call(service, String(groupId), folderId);
    assertResult(result, '删除群文件夹失败');
    const common = result?.groupFileCommonResult;
    if (common && typeof common.retCode === 'number' && common.retCode !== 0) {
      throw ActionError.internal(`删除群文件夹失败：${common.retMsg || `错误码 ${common.retCode}`}`);
    }
    return {};
  }

  private onGroupFileInfoUpdate(res: any): void {
    if (!res) return;
    const items: any[] = Array.isArray(res?.item) ? res.item : Array.isArray(res?.items) ? res.items : [];
    const peerKey = items.length > 0 ? String(items[0]?.peerId ?? res?.peerId ?? '') : String(res?.peerId ?? '');
    if (!peerKey) return;
    const waiter = this.groupFileWaiters.get(peerKey);
    if (waiter) {
      waiter.items.push(...items);
      if (res?.isEnd) {
        clearTimeout(waiter.timer);
        this.groupFileWaiters.delete(peerKey);
        waiter.resolve(waiter.items);
      }
    }
    const space = res?.groupSpaceResult ?? res?.spaceResult;
    if (space && Number.isFinite(Number(space.usedSpace)) && Number.isFinite(Number(space.totalSpace))) {
      this.cloudSpace.set(Number(peerKey), { used: Number(space.usedSpace), total: Number(space.totalSpace) });
    }
  }

  private async listGroupFiles(params: BackendActionParams, byFolder: boolean): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const folderId = byFolder ? String(params.folder_id ?? '').trim() : '';
    if (byFolder && !folderId) throw ActionError.badRequest('folder_id 不能为空');
    const service = this.richMediaService();
    const fn = service?.getGroupFileList;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 getGroupFileList');
    const body = {
      sortType: 1,
      fileCount: 100,
      startIndex: 0,
      sortOrder: 2,
      showOnlinedocFolder: 0,
      ...(folderId ? { folderId } : {}),
    };
    const items = await new Promise<any[]>((resolve) => {
      const existing = this.groupFileWaiters.get(String(groupId));
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        this.groupFileWaiters.delete(String(groupId));
        resolve([]);
      }, 4000);
      this.groupFileWaiters.set(String(groupId), { items: [], resolve, timer });
      try {
        const ret = fn.call(service, String(groupId), body);
        if (ret && typeof ret.catch === 'function') {
          ret.catch((error: Error) => {
            this.logger.debug(`getGroupFileList 失败：${error.message}`);
            const waiter = this.groupFileWaiters.get(String(groupId));
            if (waiter) {
              clearTimeout(waiter.timer);
              this.groupFileWaiters.delete(String(groupId));
              resolve([]);
            }
          });
        }
      } catch (error) {
        this.logger.debug(`getGroupFileList 失败：${(error as Error).message}`);
        clearTimeout(timer);
        this.groupFileWaiters.delete(String(groupId));
        resolve([]);
      }
    });
    const files: Record<string, unknown>[] = [];
    const folders: Record<string, unknown>[] = [];
    for (const item of items) {
      if (item?.type === 'folder' || item?.folderInfo) {
        const info = item.folderInfo ?? item;
        folders.push({
          group_id: groupId,
          folder_id: String(info.folderId ?? ''),
          folder: String(info.folderName ?? ''),
          folder_name: String(info.folderName ?? ''),
          busid: Number(info.busId ?? 102),
          create_time: Number(info.createTime ?? 0),
          creator: Number(info.creatorUin ?? 0) || 0,
          creator_name: String(info.creatorName ?? ''),
          total_file_count: Number(info.totalFileCount ?? 0),
          modify_time: Number(info.modifyTime ?? 0),
          modifier: Number(info.modifierUin ?? 0) || 0,
          modifier_name: String(info.modifierName ?? ''),
        });
      }
      if (item?.type === 'file' || item?.fileInfo) {
        const info = item.fileInfo ?? item;
        files.push(this.fileInfoToOb11(groupId, info));
      }
      // 同一 item 可能同时带 folderInfo 与 fileInfo（文件夹自身也算一条），上面两者独立处理。
    }
    return { files, folders };
  }

  private fileInfoToOb11(groupId: number, file: any): Record<string, unknown> {
    const fileUuid = String(file.fileUuid ?? file.fileUUID ?? file.uuid ?? '');
    const busId = Number(file.busId ?? file.busid ?? 102);
    let fileId = typeof file.fileId === 'string' && file.fileId ? file.fileId : '';
    if (!fileId && fileUuid) {
      fileId = `sd:${Buffer.from(JSON.stringify({
        peer: { chatType: 2, peerUid: String(groupId) },
        fileUUID: fileUuid,
        busId: Number.isFinite(busId) ? busId : 102,
      })).toString('base64url')}`;
    }
    return {
      group_id: groupId,
      file_id: fileId,
      file_name: String(file.fileName ?? file.name ?? ''),
      busid: Number.isFinite(busId) ? busId : 102,
      file_size: Number(file.fileSize ?? file.size ?? 0),
      upload_time: Number(file.uploadTime ?? 0),
      dead_time: Number(file.deadTime ?? 0),
      modify_time: Number(file.modifyTime ?? file.uploadTime ?? 0),
      download_times: Number(file.downloadTimes ?? 0),
      uploader: Number(file.uploaderUin ?? file.uploader ?? 0) || 0,
      uploader_name: String(file.uploaderName ?? file.uploaderNickName ?? ''),
    };
  }

  private async getGroupFileSystemInfo(): Promise<Record<string, unknown>> {
    const entries = [...this.cloudSpace.entries()];
    return {
      file_count: -1,
      limit_count: 10000,
      used_space: entries.reduce((sum, [, space]) => sum + (Number(space?.used) || 0), 0),
      total_space: entries.reduce((sum, [, space]) => sum + (Number(space?.total) || 0), 0) || 0,
    };
  }

  private async getGroupAtAllRemain(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const service = this.groupService();
    const fn = service?.getGroupRemainAtTimes;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 getGroupRemainAtTimes');
    const result: any = await fn.call(service, String(groupId));
    const data = result?.data ?? result;
    if (!data || data.canAtAll === undefined) {
      return { can_at_all: true, remain_at_all_count_for_group: 10, remain_at_all_count_for_uin: 10 };
    }
    return {
      can_at_all: Boolean(data.canAtAll),
      remain_at_all_count_for_group: Number(data.RemainAtAllCountForGroup ?? data.remainAtAllCountForGroup ?? 0),
      remain_at_all_count_for_uin: Number(data.RemainAtAllCountForUin ?? data.remainAtAllCountForUin ?? 0),
    };
  }

  private async uploadGroupFile(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const source = mediaSourceOf(params);
    const { filePath, fileName } = await this.prepareUploadFile(source, String(params.name ?? params.file_name ?? ''));
    // QQNT 没有独立的「上传群文件」wrapper：参考实现都是发一条带 fileElement 的群消息，
    // 由 QQ 自己完成上传并同步到群文件。成功后从回传的原始消息里取 fileUuid。
    const elements = await messageToElements(
      [{ type: 'file', data: { file: filePath, name: fileName, folder: String(params.folder ?? params.folder_id ?? '') } }],
      { ...this.context(), groupId, media: this.mediaHooks() },
    );
    const raw = await this.dispatchElements(
      { chatType: 2, peerUid: String(groupId), guildId: '' },
      elements,
    );
    const fileElement = (raw.elements ?? [])
      .map(element => element?.fileElement as Record<string, unknown> | undefined)
      .find((element): element is Record<string, unknown> => Boolean(element));
    let fileId = String(fileElement?.fileUuid ?? fileElement?.fileId ?? '');
    if (!fileId) {
      // 极少数版本回传的原始消息不带 fileUuid，稍等片刻从群文件列表反查。
      try {
        await new Promise(resolve => setTimeout(resolve, 800));
        const listed: any = await this.listGroupFiles({ group_id: groupId }, false);
        const hit = (listed.files as Array<Record<string, unknown>> | undefined)?.find(item => item.file_name === fileName);
        if (hit) fileId = String(hit.file_id ?? '');
      } catch (error) {
        this.logger.debug(`上传群文件后反查 file_id 失败：${(error as Error).message}`);
      }
    }
    return { file_id: fileId };
  }

  private async prepareUploadFile(source: string, preferredName: string): Promise<{ filePath: string; fileName: string }> {
    const trimmed = source.trim();
    if (/^(https?:|base64:|file:)/i.test(trimmed) || !fs.existsSync(trimmed)) {
      const loaded = await loadMediaBytes(trimmed, 'file');
      const fileName = preferredName || loaded.fileName || `upload-${Date.now()}`;
      const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')) : '';
      const target = mediaFallbackPath(md5Hex(loaded.bytes), ext || '.bin');
      await writeMediaFile(target, loaded.bytes);
      return { filePath: target, fileName };
    }
    const fileName = preferredName || path.basename(trimmed);
    return { filePath: trimmed, fileName };
  }

  private async setGroupPortrait(params: BackendActionParams): Promise<Record<string, unknown>> {
    const groupId = requiredId(params.group_id, 'group_id');
    const loaded = await loadMediaBytes(mediaSourceOf(params), 'image');
    const info = detectImage(loaded.bytes);
    if (!info) throw ActionError.badRequest('无法识别的图片格式，群头像需要 GIF / JPG / PNG / WEBP');
    const filePath = mediaFallbackPath(md5Hex(loaded.bytes), info.ext);
    await writeMediaFile(filePath, loaded.bytes);
    const service = this.groupService();
    const fn = service?.setHeader;
    if (typeof fn !== 'function') throw ActionError.unsupported('当前 QQNT 版本没有 setHeader');
    const result = await fn.call(service, String(groupId), filePath);
    if (result && typeof result.result === 'number' && result.result !== 0) {
      throw ActionError.internal(`设置群头像失败：${result.errMsg || (result.result === 1004022 ? '图片格式或权限不足（1004022）' : `错误码 ${result.result}`)}`);
    }
    return {};
  }

  private async getImageOrRecord(action: string, params: BackendActionParams): Promise<Record<string, unknown>> {
    const wanted = String(params.file ?? params.file_id ?? '').trim();
    if (!wanted) throw ActionError.badRequest('file 不能为空');
    let hit: { bytes: Buffer; fileName: string } | undefined;
    // 直接给本地路径时优先读取。
    try {
      const stat = fs.statSync(wanted);
      if (stat.isFile()) hit = { bytes: fs.readFileSync(wanted), fileName: path.basename(wanted) };
    } catch {
      // 不是本地文件，继续在消息缓存里找。
    }
    if (!hit) {
      const pools: Array<{ element: any; raw: RawMessage }> = [];
      for (const raw of this.messages.values()) {
        for (const element of raw.elements ?? []) {
          if (action === 'get_image' && element.picElement) pools.push({ element: element.picElement, raw });
          if (action === 'get_record' && element.pttElement) pools.push({ element: element.pttElement, raw });
        }
      }
      const matched = pools.find(({ element }) => [element.sourcePath, element.filePath, element.fileUuid, element.fileName, element.originImageUrl, element.md5HexStr]
        .some(value => typeof value === 'string' && value !== '' && (value === wanted || value.includes(wanted) || wanted.includes(value))));
      const element = matched?.element;
      if (element?.sourcePath && fs.existsSync(element.sourcePath)) {
        hit = { bytes: fs.readFileSync(element.sourcePath), fileName: path.basename(element.sourcePath) };
      } else if (matched) {
        // 让 QQ 把远程媒体下载到本地缓存。
        for (const candidate of [element?.sourcePath, element?.originImageUrl, element?.filePath, matched.raw.msgId]) {
          if (!candidate) continue;
          try {
            const result: any = await this.msgService()?.downloadMedia?.(matched.raw.msgId, candidate);
            const pathValue = result?.filePath ?? result?.file_path ?? result?.path ?? '';
            if (pathValue && fs.existsSync(pathValue)) {
              hit = { bytes: fs.readFileSync(pathValue), fileName: path.basename(pathValue) };
              break;
            }
          } catch {
            // try next candidate
          }
        }
      }
    }
    if (!hit) throw ActionError.notFound(`找不到媒体 ${wanted}（get_${action === 'get_image' ? 'image' : 'record'} 仅能解析本地路径或当前进程已缓存的消息媒体）`);
    if (action === 'get_record') {
      const outFormat = String(params.out_format ?? '').trim().toLowerCase();
      const currentExt = (hit.fileName.split('.').pop() ?? '').toLowerCase();
      if (outFormat && outFormat !== currentExt) {
        throw ActionError.unsupported(`get_record 不支持转码（当前 ${currentExt || '未知'} → ${outFormat}）；请直接使用原格式`);
      }
    }
    return {
      file: '',
      file_name: hit.fileName,
      file_size: hit.bytes.length,
      base64: hit.bytes.toString('base64'),
    };
  }

  private context(): ConvertContext {
    return {
      selfId: this.selfId,
      selfUid: this.selfUid,
      ids: this.ids,
      resolveUin: uid => this.resolveUin(uid),
      resolveUid: uin => this.resolveUid(uin),
      rawOf: id => this.messages.get(Number(id)),
      groupOf: groupId => this.groups.get(groupId),
      memberOf: (groupId, uid) => this.members.get(groupId)?.get(uid),
      memberByUin: (groupId, uin) => this.findMember(groupId, uin),
    };
  }

  private emit(event: OneBotEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn(`事件监听器异常：${(error as Error).message}`);
      }
    }
  }

  private msgService(): any {
    return this.session?.getMsgService?.();
  }

  private groupService(): any {
    return this.session?.getGroupService?.();
  }

  private buddyService(): any {
    return this.session?.getBuddyService?.();
  }

  private profileService(): any {
    return this.session?.getProfileService?.();
  }

  private makeUniqueId(chatType: number): string {
    try {
      const id = this.msgService()?.generateMsgUniqueId?.(chatType, String(Date.now()));
      if (id) return String(id);
    } catch {
      // ignore
    }
    return `shadowdream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function decodeXmlText(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 从合并转发的 xmlContent（url 节点里的 `<item>`）中尽量还原节点文本。 */
function parseForwardXml(xml: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const itemRe = /<item[^>]*>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml))) {
    const body = match[1];
    const title = decodeXmlText((body.match(/<title[^>]*>([\s\S]*?)<\/title>/) ?? [])[1] ?? '').trim();
    const summary = decodeXmlText((body.match(/<(?:summary|content)[^>]*>([\s\S]*?)<\/(?:summary|content)>/) ?? [])[1] ?? '').trim();
    out.push({
      sender: { user_id: 0, nickname: title || '未知' },
      time: Math.floor(Date.now() / 1000),
      message: summary ? [{ type: 'text', data: { text: summary } }] : [],
      raw_message: summary,
      message_id: 0,
    });
  }
  return out;
}

/** 还原 fileInfoToOb11 生成的内部 file_id（sd: 前缀 + base64url JSON）。 */
function decodeGroupFileId(fileId: string): { fileUUID?: string; busId?: number } | undefined {
  if (!fileId) return undefined;
  try {
    if (fileId.startsWith('sd:')) {
      return JSON.parse(Buffer.from(fileId.slice(3), 'base64url').toString('utf8'));
    }
    if (fileId.startsWith('{')) return JSON.parse(fileId);
  } catch {
    // 旧客户端传来的不透明 file_id，按原样交给调用方当作 fileUUID。
  }
  return undefined;
}

function requiredId(value: unknown, name: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) throw ActionError.badRequest(`${name} 必须是正整数`);
  return Math.trunc(num);
}

function assertResult(result: { result?: number; errMsg?: string } | undefined, label: string): void {
  if (result && typeof result.result === 'number' && result.result !== 0) {
    throw ActionError.internal(`${label}：${result.errMsg || `错误码 ${result.result}`}`);
  }
}

/** QQNT 的 wrapper 有时返回 Map，有时返回普通对象/数组；统一按 key 取值。 */
function mapEntry(map: any, key: string): any {
  if (!map) return undefined;
  if (typeof map.get === 'function') return map.get(key);
  if (Array.isArray(map)) {
    const hit = map.find((item: any) => item?.uid === key || item?.uin === key || item?.key === key);
    return hit?.value ?? hit;
  }
  return map[key];
}

/** 媒体段的来源：优先 file，其次 url / path（不同 OneBot 后端的习惯）。 */
function mediaSourceOf(data: Record<string, unknown>): string {
  for (const key of ['file', 'url', 'path'] as const) {
    const value = data[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  throw ActionError.badRequest('媒体段缺少 file，也没有 url / path');
}

/** 保证有扩展名；QQ 的媒体缓存路径依赖扩展名区分格式。 */
function withExtension(name: string, fallback: string): string {
  const base = name && name.trim() ? name.trim() : fallback;
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.')) : '';
  return ext && ext.length <= 6 ? base : fallback;
}
