import {
  ActionError,
  toCQCode,
  type FriendInfo,
  type GroupInfo,
  type GroupMemberInfo,
  type MessageEvent,
  type MessageSegment,
} from '@shadowdream/core';
import type { MessageIdRegistry } from '@shadowdream/core';

/**
 * 对 NTQQ wrapper 的最小结构描述。
 *
 * 这里刻意不做完整建模：QQ 的字段在不同版本间会增删，后端只依赖真正
 * 用到的那部分，避免因为多写一个可选字段就与新版 wrapper 冲突。
 */
export interface RawMessage {
  msgId: string;
  msgSeq: string;
  msgTime: string;
  chatType: number;
  peerUid: string;
  peerUin?: string;
  senderUid: string;
  senderUin: string;
  sendNickName: string;
  sendRemarkName?: string;
  sendMemberName?: string;
  elements: MessageElement[];
  guildId?: string;
  clientSeq?: string;
  sendStatus?: number;
  recallTime?: string;
  msgRandom?: string;
}

export interface MessageElement {
  elementType: number;
  elementId: string;
  textElement?: {
    content: string;
    atType: number;
    atUid: string;
    atTinyId?: string;
    atNtUid?: string;
  };
  faceElement?: {
    faceIndex: number;
    faceType: number;
    faceText?: string;
    pokeType?: number;
    resultId?: string;
    packId?: string;
    stickerId?: string;
    sourceType?: number;
    stickerType?: number;
    surpriseId?: string;
  };
  picElement?: {
    filePath?: string;
    fileName?: string;
    fileUuid?: string;
    fileSize?: string | number;
    picWidth?: number;
    picHeight?: number;
    picSubType?: number;
    summary?: string;
    originImageUrl?: string;
  };
  pttElement?: {
    filePath?: string;
    fileName?: string;
    fileUuid?: string;
    duration?: number;
  };
  videoElement?: {
    filePath?: string;
    fileName?: string;
    fileUuid?: string;
    fileSize?: string;
    fileTime?: number;
  };
  fileElement?: {
    fileName?: string;
    filePath?: string;
    fileSize?: string;
    fileUuid?: string;
  };
  replyElement?: {
    replayMsgId?: string;
    replayMsgSeq?: string;
    senderUin?: string;
    replyMsgTime?: string;
    replyMsgClientSeq?: string;
  };
  marketFaceElement?: {
    emojiId?: string;
    faceName?: string;
    emojiPackageId?: number;
  };
  arkElement?: { bytesData?: string };
  markdownElement?: { content?: string };
  multiForwardMsgElement?: { resId?: string; xmlContent?: string };
  grayTipElement?: {
    subElementType?: number;
    jsonGrayTipElement?: {
      busiId?: string;
      jsonStr?: string;
      xmlToJsonParam?: {
        templId?: string;
        templParam?: Map<string, string> | Record<string, string>;
      };
    };
    groupElement?: {
      type?: number;
      groupCode?: string;
      memberUid?: string;
      memberUin?: string;
      adminUid?: string;
      adminUin?: string;
      shutUp?: string;
    };
    revokeElement?: {
      operatorUid?: string;
      operatorNick?: string;
      isSelfOperate?: boolean;
      wording?: string;
    };
  };
}

export interface GroupLike {
  remarkName?: string;
  groupCode: string;
  groupName: string;
  memberCount: number;
  maxMember: number;
  groupOwnerId?: { memberUin?: string; memberUid?: string };
  createTime?: string;
}

export interface MemberLike {
  uid: string;
  uin: string;
  nick: string;
  cardName?: string;
  remark?: string;
  role: number;
  joinTime?: string;
  lastSpeakTime?: string;
  memberSpecialTitle?: string;
  shutUpTime?: number;
}

export interface ConvertContext {
  selfId: number;
  selfUid: string;
  ids: MessageIdRegistry;
  resolveUin(uid: string): number;
  resolveUid(uin: number): Promise<string>;
  rawOf(oneBotId: number | string): RawMessage | undefined;
  groupOf(groupId: number): GroupLike | undefined;
  memberOf(groupId: number, uid: string): MemberLike | undefined;
  /** 发送时所在群；私聊为 undefined。 */
  groupId?: number;
  memberByUin?(groupId: number, uin: number): MemberLike | undefined;
  /**
   * 媒体段（图片 / 语音）的上传钩子。由后端在发送时注入：它负责把本地文件
   * 放进 QQ 的富媒体缓存目录并构造 picElement / pttElement。
   * 不注入时媒体段仍然明确报 1401。
   */
  media?: MediaHooks;
}

export interface MediaHooks {
  image(data: Record<string, unknown>): Promise<Record<string, unknown>>;
  record(data: Record<string, unknown>): Promise<Record<string, unknown>>;
  video(data: Record<string, unknown>): Promise<Record<string, unknown>>;
  file(data: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const ROLE: Record<number, 'owner' | 'admin' | 'member'> = {
  4: 'owner',
  3: 'admin',
  2: 'member',
};

export function elementsToSegments(elements: MessageElement[], ctx: ConvertContext): MessageSegment[] {
  const out: MessageSegment[] = [];
  for (const element of elements ?? []) {
    switch (element.elementType) {
      case 1: {
        const text = element.textElement;
        if (!text) break;
        const content = String(text.content ?? '');
        if (text.atType && text.atType > 0) {
          let qq: number | string = 0;
          if (text.atType === 1) {
            qq = 'all';
          } else {
            const candidates = [text.atUid, text.atNtUid].filter(Boolean).map(String);
            for (const candidate of candidates) {
              // 群里 @ 机器人时，atUid 可能就是自己的 UID；直接映射，避免 @0。
              if (candidate === ctx.selfUid) { qq = ctx.selfId; break; }
              const member = ctx.groupId ? ctx.memberOf(ctx.groupId, candidate) : undefined;
              if (member?.uin) { qq = Number(member.uin); break; }
              const uin = ctx.resolveUin(candidate);
              if (uin) { qq = uin; break; }
              if (/^\d{5,12}$/.test(candidate)) { qq = Number(candidate); break; }
            }
          }
          out.push({ type: 'at', data: { qq: String(qq) } });
          // NTQQ 的 at 与文字在同一个 textElement 里，把 "@昵称" 前缀去掉。
          const stripped = content.replace(/^@[^\s]+\s*/, '');
          if (stripped) out.push({ type: 'text', data: { text: stripped } });
        } else if (content) {
          out.push({ type: 'text', data: { text: content } });
        }
        break;
      }
      case 2: {
        const pic = element.picElement;
        if (!pic) break;
        out.push({
          type: 'image',
          data: {
            file: pic.filePath || pic.fileName || pic.fileUuid || '',
            url: pic.originImageUrl ?? '',
            sub_type: pic.picSubType === 0 ? 0 : 1,
            ...(pic.summary ? { summary: pic.summary } : {}),
          },
        });
        break;
      }
      case 3: {
        const file = element.fileElement;
        if (!file) break;
        out.push({
          type: 'file',
          data: {
            file: file.filePath || file.fileName || file.fileUuid || '',
            name: file.fileName ?? '',
            size: Number(file.fileSize ?? 0),
          },
        });
        break;
      }
      case 4: {
        const ptt = element.pttElement;
        if (!ptt) break;
        out.push({
          type: 'record',
          data: {
            file: ptt.filePath || ptt.fileUuid || ptt.fileName || '',
            duration: ptt.duration ?? 0,
          },
        });
        break;
      }
      case 5: {
        const video = element.videoElement;
        if (!video) break;
        out.push({
          type: 'video',
          data: {
            file: video.filePath || video.fileName || video.fileUuid || '',
            duration: video.fileTime ?? 0,
          },
        });
        break;
      }
      case 6: {
        const face = element.faceElement;
        if (!face) break;
        // 骰子 / 猜拳：QQNT 把它发成 FACE 元素，faceIndex 358=骰子、359=包剪锤。
        if (face.faceIndex === 358 || face.faceIndex === 359) {
          out.push({
            type: face.faceIndex === 358 ? 'dice' : 'rps',
            data: { result: String(face.resultId ?? '') },
          });
          break;
        }
        // 旧版戳一戳：faceType===5。
        if (face.faceType === 5) {
          out.push({
            type: 'poke',
            data: {
              type: String(face.pokeType ?? 0),
              id: String(face.faceIndex ?? 0),
            },
          });
          break;
        }
        out.push({ type: 'face', data: { id: String(face.faceIndex ?? 0) } });
        break;
      }
      case 7: {
        const reply = element.replyElement;
        if (!reply?.replayMsgId) break;
        out.push({
          type: 'reply',
          data: { id: String(ctx.ids.toOneBot(reply.replayMsgId)) },
        });
        break;
      }
      case 10: {
        if (element.arkElement?.bytesData) {
          out.push({ type: 'json', data: { data: element.arkElement.bytesData } });
        }
        break;
      }
      case 11: {
        const mface = element.marketFaceElement;
        if (!mface) break;
        out.push({
          type: 'mface',
          data: {
            id: mface.emojiId ?? '',
            name: mface.faceName ?? '',
            summary: mface.faceName ?? '',
          },
        });
        break;
      }
      case 13: {
        if (element.arkElement?.bytesData) {
          out.push({ type: 'xml', data: { data: element.arkElement.bytesData } });
        }
        break;
      }
      case 14: {
        if (element.markdownElement?.content) {
          out.push({ type: 'markdown', data: { content: element.markdownElement.content } });
        }
        break;
      }
      case 16: {
        if (element.multiForwardMsgElement?.resId) {
          out.push({
            type: 'forward',
            data: { id: element.multiForwardMsgElement.resId },
          });
        }
        break;
      }
      case 8:
        // 灰条（撤回、拍一拍、群操作）在 QQNT 里是独立通知，
        // 0.1 先交给 onMsgRecall 处理，不在消息体里伪造文本。
        break;
      default:
        break;
    }
  }
  return out;
}

export function rawToEvent(
  raw: RawMessage,
  ctx: ConvertContext,
  postType: 'message' | 'message_sent' = 'message',
): MessageEvent {
  const isGroup = raw.chatType === 2;
  const groupId = isGroup ? Number(raw.peerUid) : undefined;
  const senderUin = Number(raw.senderUin) || ctx.resolveUin(raw.senderUid);
  // 私聊消息的 peerUin 就是好友 QQ 号；自己发出的消息用它作为 target_id。
  const peerUin = Number(raw.peerUin) || ctx.resolveUin(raw.peerUid) || senderUin;
  const member = groupId ? ctx.memberOf(groupId, raw.senderUid) : undefined;
  const message = normalizeMultimsgForward(
    raw,
    elementsToSegments(raw.elements, groupId === undefined ? ctx : { ...ctx, groupId }),
  );
  const base: MessageEvent = {
    time: Number(raw.msgTime) || Math.floor(Date.now() / 1000),
    self_id: ctx.selfId,
    post_type: postType,
    message_type: isGroup ? 'group' : 'private',
    sub_type: isGroup ? 'normal' : 'friend',
    message_id: ctx.ids.toOneBot(raw.msgId),
    user_id: postType === 'message_sent' ? ctx.selfId : senderUin,
    message,
    raw_message: toCQCode(message),
    font: 0,
    sender: {
      user_id: postType === 'message_sent' ? ctx.selfId : senderUin,
      nickname: postType === 'message_sent'
        ? (raw.sendNickName || '我')
        : (raw.sendNickName || member?.nick || ''),
      card: raw.sendMemberName || member?.cardName || '',
      role: postType === 'message_sent'
        ? (member ? ROLE[member.role] ?? 'member' : 'owner')
        : (member ? ROLE[member.role] ?? 'member' : 'member'),
    },
    ...(groupId === undefined ? {} : { group_id: groupId }),
    ...(postType === 'message_sent' && !isGroup ? { target_id: peerUin } : {}),
  };
  return base;
}

/**
 * 真机收到的合并转发常以 ARK(10) `com.tencent.multimsg` 的形式出现，
 * 而不是旧式的 `elementType:16 multiForwardMsgElement`。对 OneBot 调用方
 * 统一暴露为 `forward` 段，`id` 使用内部消息 ID，与 `send_forward_msg`
 * 返回的 `forward_id` 以及 `get_forward_msg` 的入参保持一致。
 */
function normalizeMultimsgForward(raw: RawMessage, message: MessageSegment[]): MessageSegment[] {
  if (!Array.isArray(raw.elements)) return message;
  for (const element of raw.elements) {
    if (element.elementType !== 10) continue;
    const bytesData = element.arkElement?.bytesData;
    if (typeof bytesData !== 'string' || !bytesData.includes('com.tencent.multimsg')) continue;
    let json: any;
    try {
      json = JSON.parse(bytesData);
    } catch {
      continue;
    }
    if (json?.app !== 'com.tencent.multimsg') continue;
    const index = message.findIndex(segment => segment.type === 'json' && segment.data?.data === bytesData);
    if (index >= 0) {
      message[index] = { type: 'forward', data: { id: String(raw.msgId) } };
    }
  }
  return message;
}

export function rawToMessageInfo(raw: RawMessage, ctx: ConvertContext): Record<string, unknown> {
  const event = rawToEvent(raw, ctx);
  const isGroup = raw.chatType === 2;
  const senderUin = Number(raw.senderUin) || ctx.resolveUin(raw.senderUid);
  const peerUin = Number(raw.peerUin) || ctx.resolveUin(raw.peerUid) || 0;
  // 缓存里的自己发出的私聊消息同样带上 target_id，与 mock / 发送事件的形状一致。
  const outgoingPrivate = !isGroup && (senderUin === ctx.selfId || raw.senderUid === ctx.selfUid);
  return {
    message_id: event.message_id,
    real_id: event.message_id,
    sender: event.sender,
    time: event.time,
    message_type: event.message_type,
    message: event.message,
    raw_message: event.raw_message,
    message_format: 'array',
    ...(event.group_id === undefined ? {} : { group_id: event.group_id }),
    user_id: event.user_id,
    ...(outgoingPrivate && peerUin ? { target_id: peerUin } : {}),
  };
}

function elementId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * OneBot 消息段 → NTQQ sendMsg 元素。
 *
 * 支持 text / at / face / reply / json / mface / image / record / video / file。
 * 媒体类交给 `ctx.media` 钩子（后端负责落盘、转码与缩略图），没有钩子时明确
 * 返回 1401，而不是发出一条坏消息。
 */
export async function messageToElements(
  message: MessageSegment[],
  ctx: ConvertContext,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const segment of message) {
    const data = segment.data ?? {};
    switch (segment.type) {
      case 'text':
        out.push({
          elementType: 1,
          elementId: elementId(),
          textElement: {
            content: String(data.text ?? ''),
            atType: 0,
            atUid: '',
            atTinyId: '',
            atNtUid: '',
          },
        });
        break;
      case 'at': {
        // QQNT 的 @ 只在群里有效；私聊直接忽略，避免发出坏消息。
        if (!ctx.groupId) break;
        const qq = data.qq === 'all' ? 'all' : String(data.qq ?? '');
        if (qq === 'all') {
          out.push({
            elementType: 1,
            elementId: elementId(),
            textElement: {
              content: '@全体成员',
              atType: 1,
              atUid: 'all',
              atTinyId: '',
              atNtUid: 'all',
            },
          });
          break;
        }
        const uin = Number(qq);
        const member = ctx.memberByUin?.(ctx.groupId, uin);
        const uid = member?.uid || await ctx.resolveUid(uin);
        if (!uid) throw ActionError.badRequest(`无法解析 @${qq} 的 NTQQ UID`);
        // 注意：atUid 是 QQ 号，atNtUid 才是 NTQQ UID；content 用群昵称。
        const name = member?.cardName || member?.nick || String(qq);
        out.push({
          elementType: 1,
          elementId: elementId(),
          textElement: {
            content: `@${name}`,
            atType: 2,
            atUid: String(qq),
            atTinyId: '',
            atNtUid: uid,
          },
        });
        break;
      }
      case 'face':
        out.push({
          elementType: 6,
          elementId: elementId(),
          faceElement: {
            faceIndex: Number(data.id ?? 0),
            faceType: 1,
            faceText: `/${String(data.id ?? '')}`,
          },
        });
        break;
      case 'dice':
      case 'rps':
        // 骰子 / 猜拳走 QQNT 的表情动画通道（FACE faceType=3，AniSticke）。
        out.push({
          elementType: 6,
          elementId: elementId(),
          faceElement: {
            faceIndex: segment.type === 'dice' ? 358 : 359,
            faceType: 3,
            faceText: segment.type === 'dice' ? '[骰子]' : '[包剪锤]',
            packId: '1',
            stickerId: segment.type === 'dice' ? '33' : '34',
            sourceType: 1,
            stickerType: 2,
            surpriseId: '',
          },
        });
        break;
      case 'markdown':
        out.push({
          elementType: 14,
          elementId: elementId(),
          markdownElement: { content: String(data.content ?? '') },
        });
        break;
      case 'share':
        // OneBot 的分享卡片在 QQNT 中是 ARK(json) 元素。
        out.push({
          elementType: 10,
          elementId: elementId(),
          arkElement: {
            bytesData: JSON.stringify({
              app: 'com.tencent.structmsg',
              view: 'news',
              prompt: String(data.title ?? ''),
              meta: {
                news: {
                  title: String(data.title ?? ''),
                  desc: String(data.content ?? ''),
                  jumpUrl: String(data.url ?? ''),
                  preview: String(data.image ?? ''),
                },
              },
            }),
          },
        });
        break;
      case 'music': {
        // 不依赖第三方签名服务：构造静态音乐卡片 ARK（部分客户端可能不渲染）。
        const title = String(data.title ?? '');
        out.push({
          elementType: 10,
          elementId: elementId(),
          arkElement: {
            bytesData: JSON.stringify({
              app: 'com.tencent.structmsg',
              view: 'music',
              prompt: `[音乐]${title}`,
              meta: {
                music: {
                  title,
                  desc: String(data.content ?? ''),
                  jumpUrl: String(data.url ?? ''),
                  musicUrl: String(data.audio ?? ''),
                  preview: String(data.image ?? ''),
                },
              },
            }),
          },
        });
        break;
      }
      case 'contact':
        out.push({
          elementType: 10,
          elementId: elementId(),
          arkElement: {
            bytesData: JSON.stringify({
              app: 'com.tencent.contact.lua',
              view: 'contact',
              prompt: '[推荐联系人]',
              meta: {
                contact: {
                  type: String(data.type ?? 'qq'),
                  id: String(data.id ?? ''),
                },
              },
            }),
          },
        });
        break;
      case 'location':
        out.push({
          elementType: 10,
          elementId: elementId(),
          arkElement: {
            bytesData: JSON.stringify({
              app: 'com.tencent.map',
              view: 'LocationShare',
              prompt: `[位置]${String(data.title ?? '')}`,
              meta: {
                Location: {
                  lat: String(data.lat ?? ''),
                  lng: String(data.lon ?? data.lng ?? ''),
                  title: String(data.title ?? ''),
                  address: String(data.content ?? ''),
                },
              },
            }),
          },
        });
        break;
      case 'poke':
      case 'node':
        throw ActionError.unsupported(`QQNT 插件不支持直接把 ${segment.type} 作为消息段发送；请改用 ${segment.type === 'poke' ? 'send_poke / friend_poke / group_poke' : 'send_forward_msg / send_group_forward_msg / send_private_forward_msg'}。`);
      case 'reply': {
        const raw = ctx.rawOf(String(data.id ?? ''));
        if (!raw) {
          throw ActionError.badRequest('reply 段引用的消息不在缓存中，无法构造回复');
        }
        out.push({
          elementType: 7,
          elementId: elementId(),
          replyElement: {
            replayMsgId: raw.msgId,
            replayMsgSeq: raw.msgSeq,
            senderUin: raw.senderUin,
            replyMsgTime: raw.msgTime,
            replyMsgClientSeq: raw.clientSeq ?? '0',
          },
        });
        break;
      }
      case 'json':
        out.push({
          elementType: 10,
          elementId: elementId(),
          arkElement: { bytesData: String(data.data ?? '') },
        });
        break;
      case 'xml':
        out.push({
          elementType: 13,
          elementId: elementId(),
          arkElement: { bytesData: String(data.data ?? '') },
        });
        break;
      case 'mface':
        out.push({
          elementType: 11,
          elementId: elementId(),
          marketFaceElement: {
            emojiId: String(data.id ?? ''),
            faceName: String(data.name ?? data.summary ?? ''),
            emojiPackageId: Number(data.package_id ?? 0),
          },
        });
        break;
      case 'image':
      case 'record':
      case 'video':
      case 'file': {
        const hook = segment.type === 'image' ? ctx.media?.image
          : segment.type === 'record' ? ctx.media?.record
            : segment.type === 'video' ? ctx.media?.video
              : ctx.media?.file;
        if (!hook) {
          throw ActionError.unsupported(
            `QQNT 插件暂不支持发送 ${segment.type}：媒体上传通道不可用。`
            + ' text / at / face / reply / json / mface 已可用。',
          );
        }
        out.push(await hook(data));
        break;
      }
      default:
        throw ActionError.unsupported(`QQNT 插件暂不支持的消息段：${segment.type}`);
    }
  }
  return out;
}

export function groupToInfo(group: GroupLike): GroupInfo {
  const owner = Number(group.groupOwnerId?.memberUin ?? 0);
  return {
    group_id: Number(group.groupCode),
    group_name: group.groupName,
    member_count: group.memberCount,
    max_member_count: group.maxMember,
    ...(owner ? { owner_id: owner } : {}),
    ...(group.createTime ? { create_time: Number(group.createTime) } : {}),
    ...(group.remarkName ? { group_remark: String(group.remarkName) } : {}),
  };
}

export function memberToInfo(groupId: number, member: MemberLike): GroupMemberInfo {
  return {
    group_id: groupId,
    user_id: Number(member.uin),
    nickname: member.nick,
    card: member.cardName ?? '',
    role: ROLE[member.role] ?? 'member',
    ...(member.joinTime ? { join_time: Number(member.joinTime) } : {}),
    ...(member.lastSpeakTime ? { last_sent_time: Number(member.lastSpeakTime) } : {}),
    title: member.memberSpecialTitle ?? '',
  };
}

export function friendToInfo(profile: Record<string, unknown>): FriendInfo {
  // 真机 getCoreAndBaseInfo 返回的 SimpleInfo 是 { uin, uid, coreInfo:{nick,remark,...}, baseInfo:{sex,age,...} }；
  // 测试与旧版本也有扁平形状，这里两种都认。
  const core = (profile.coreInfo ?? {}) as Record<string, unknown>;
  const base = (profile.baseInfo ?? {}) as Record<string, unknown>;
  const rawSex = base.sex ?? profile.sex;
  const nick = profile.nick ?? profile.nickname ?? core.nick ?? '';
  const remark = profile.remark ?? core.remark ?? '';
  return {
    user_id: Number(profile.uin ?? core.uin ?? 0),
    nickname: String(nick),
    remark: String(remark),
    sex: Number(rawSex) === 1 ? 'male' : Number(rawSex) === 2 ? 'female' : 'unknown',
    age: Number(base.age ?? profile.age ?? 0) || 0,
  };
}
