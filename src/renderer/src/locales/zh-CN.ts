const zhCN = {
  translation: {
    common: {
      appName: 'Aurora',
      comingSoon: '建设中',
      comingSoonHint: '该模块将在后续里程碑解锁，先去看看其他功能吧。',
      switchTheme: '切换主题',
      switchLanguage: '切换语言',
      themeDark: '暗色',
      themeLight: '亮色',
      themeSystem: '跟随系统'
    },
    nav: {
      dashboard: '首页',
      teleprompter: '提词器',
      recognize: '识别工作台',
      records: '识别记录',
      calendar: '学习日历',
      toolbox: '媒体工具箱',
      settings: '设置'
    },
    dashboard: {
      greetingMorning: '早上好',
      greetingAfternoon: '下午好',
      greetingEvening: '晚上好',
      greetingNight: '夜深了',
      subtitle: '保持节奏，把每一次练习都变成实力。',
      statTotal: '累计识别',
      statStreak: '连续练习',
      statPoints: '学习积分',
      statUnitTimes: '次',
      statUnitDays: '天',
      statUnitPoints: '分',
      sectionModules: '功能模块',
      sectionWeek: '本周任务',
      sectionRecent: '最近活动',
      sectionStarJar: '星星罐',
      recentEmpty: '还没有练习记录，去识别一段音频开始吧。',
      weekEmpty: '本周还没有抽题，去「本周任务」抽一抽。',
      starJarHint: '每完成一次识别或练习，就会有一颗折纸星落进罐子。',
      cardTeleprompter: '跟随音频卡拉 OK 式跟读',
      cardRecognize: '本地 STT / OCR 一键转写',
      cardCalendar: '活跃热力与积分趋势',
      cardToolbox: '转码 / 提取音轨 / 裁剪'
    },
    player: {
      play: '播放',
      pause: '暂停',
      back5: '后退5秒',
      forward5: '前进5秒',
      speed: '倍速',
      volume: '音量',
      modeKaraoke: '卡拉 OK',
      modeLine: '逐行',
      modeScroll: '滚动',
      fontSize: '字号',
      scrollSpeed: '滚动速度',
      focusMode: '专注模式'
    },
    teleprompter: {
      openMedia: '打开媒体',
      importTranscript: '导入字幕',
      dropHint: '将音频或视频文件拖放到这里，或点击下方按钮选择',
      supportedFormats: '支持 MP3 / WAV / FLAC / OGG / M4A / AAC / MP4 / WebM / MOV',
      emptyTitle: '打开一个媒体文件开始跟读',
      loadedHint: '导入字幕后这里会显示卡拉 OK 台词',
      errorDismiss: '关闭提示',
      enginePcm: 'PCM 引擎：变速会改变音高',
      calibrate: '偏移校准',
      calReset: '重置',
      offsetHint: '高亮与音频不同步时微调毫秒（正数让高亮提前）',
      imported: '已导入字幕',
      exportLabel: '导出',
      exportSrt: 'SRT 字幕',
      exportVtt: 'VTT 字幕',
      exportJson: 'JSON 文档',
      exportSaved: '已导出',
      exportFailed: '导出失败',
      dropError: '无法读取拖入文件的路径，请改用「打开媒体」',
      practiceDone: '练习已完成 +1',
      practiceHint: '播放累计达到 80% 即记为完成',
      wordEditor: {
        title: '编辑词',
        mergeNext: '合并下词',
        splitWord: '拆分',
        applyEdit: '应用',
        cancelEdit: '取消'
      }
    },
    recognize: {
      title: '识别工作台',
      dropHint: '拖放音频、视频、图片或文本文件到这里，或点击选择',
      formatsLine:
        '音频（mp3 wav flac ape m4a…）· 视频（mp4 mkv mov webm…）· 图片（png jpg webp…）· 文本（txt md json srt vtt）',
      chooseFile: '选择文件',
      fileClear: '移除文件',
      dropError: '无法读取拖入文件的路径，请改用「选择文件」',
      enginesLoading: '加载引擎…',
      unavailable: '不可用',
      modelHint: '引擎模型未就绪：请在「设置 → 模型管理」下载或手动导入（设置页占位，后续计划）。',
      modelHintAction: '前往设置',
      start: '开始识别',
      cancel: '取消',
      running: '识别进行中',
      errorDismiss: '关闭提示',
      options: {
        engine: '识别引擎',
        language: '语言',
        backend: '识别后端',
        outputs: '输出格式',
        allFormats: '全部',
        swDiarize: '说话人分离',
        diarizeHint: '需要质量引擎（后续计划）',
        swTimestamps: '时间戳',
        swUncertain: '标记不确定内容',
        swPunct: '标点恢复',
        swNormalize: '文本规范化'
      },
      backend: {
        auto: '自动',
        text: '转写文本',
        stt: 'STT / ASR',
        ocr: 'OCR'
      },
      lang: {
        auto: '自动',
        zh: '中文',
        en: 'English',
        ja: '日本語',
        ko: '한국어',
        fr: 'Français',
        de: 'Deutsch',
        es: 'Español',
        ru: 'Русский'
      },
      phase: {
        preprocess: '预处理',
        recognize: '识别中',
        post: '后处理',
        write: '写出结果',
        done: '完成',
        error: '失败'
      },
      toast: {
        done: '已收录入识别记录',
        duplicate: '同文材料已存在，本次仅记录活动',
        canceled: '已取消'
      }
    },
    settings: {
      title: '设置',
      appearance: '外观',
      language: '语言',
      storage: '存储位置',
      models: '模型管理',
      logs: '日志'
    }
  }
}

export default zhCN
