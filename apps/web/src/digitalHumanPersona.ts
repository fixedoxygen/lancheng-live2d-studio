import type { AvatarParams } from '@lumia/core-engine';

export interface PersonaReply {
  text: string;
  moodAction?: Partial<AvatarParams>;
}

export const LUMIA_INTRO_LINE =
  '你好，我是「岚澄」——专为这个工坊设计的 100% 原创画室绘灵。我的眼睛、发丝和百褶裙都已拆成独立图层，你可以随时抓拽我的裙摆、切换光影画风，或者上传自己的立绘体验一键生成！';

export function generatePersonaReply(userInput: string): PersonaReply {
  const q = userInput.trim().toLowerCase();

  if (q.includes('介绍') || q.includes('你是谁') || q.includes('hello') || q.includes('hi')) {
    return {
      text: LUMIA_INTRO_LINE,
      moodAction: { headZ: 0.25, mouthForm: 0.65, eyeOpenL: 0.92, eyeOpenR: 0.92 },
    };
  }

  if (q.includes('版权') || q.includes('风控') || q.includes('安全') || q.includes('协议')) {
    return {
      text: '风控是这个项目的一号原则：代码采用 MIT 协议洁净室编写，不含任何闭源 Cubism SDK 或传染性代码；内置示范角色只有我这个原创 OC，用户上传的画作也只在本地浏览器会话处理，不落盘不公开。',
      moodAction: { headZ: -0.2, headY: 0.15, mouthForm: 0.35 },
    };
  }

  if (q.includes('cubism') || q.includes('vtube') || q.includes('导出') || q.includes('psd')) {
    return {
      text: '你可以在「拆层与导出」标签页直接点击导出标准分层 PSD，里面已按眼、嘴、前发、后发、百褶裙分好组并补全遮挡；想在 OBS 直接直播也可以切到顶部的「桌面宠物 / 透明直播窗」。',
      moodAction: { headX: 0.22, browY: 0.35, mouthForm: 0.5 },
    };
  }

  if (q.includes('裙') || q.includes('物理') || q.includes('抓') || q.includes('白模')) {
    return {
      text: '切到「物理与抓拽」面板并开启抓拽模式，就可以直接用鼠标扯动我的百褶裙、双马尾或呆毛并留下固定图钉！还可以点开「白模素体」检查转头和折痕光影。',
      moodAction: { headZ: 0.24, eyeOpenL: 1, eyeOpenR: 0, mouthForm: 0.68 },
    };
  }

  if (q.includes('画风') || q.includes('打光') || q.includes('webgpu') || q.includes('webgl')) {
    return {
      text: '我跑在 WebGPU / WebGL2 双后端上：支持原画、暮光、烛火、月夜提灯 4 种 PBR 重打光，还有赛璐璐、丙烯、岩彩金箔、漫画网点、全息镭射和水彩 7 种着色器！',
      moodAction: { headY: 0.2, headX: -0.2, mouthForm: 0.55 },
    };
  }

  return {
    text: `收到你的消息：「${userInput.trim()}」。我已同步驱动 AIUEO 口型与头部微动！你也可以试试点击「一键 AI 生成」，加载我的概念原画图看看单图拆层和 14 项 QA 门禁效果。`,
    moodAction: { headZ: 0.15, mouthForm: 0.45 },
  };
}
