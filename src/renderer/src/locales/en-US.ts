const enUS = {
  translation: {
    common: {
      appName: 'Aurora',
      comingSoon: 'Coming soon',
      comingSoonHint: 'This module unlocks in a later milestone — explore the others meanwhile.',
      switchTheme: 'Toggle theme',
      switchLanguage: 'Switch language',
      themeDark: 'Dark',
      themeLight: 'Light',
      themeSystem: 'System'
    },
    nav: {
      dashboard: 'Home',
      teleprompter: 'Teleprompter',
      recognize: 'ASR Studio',
      records: 'Records',
      calendar: 'Study Calendar',
      toolbox: 'Media Toolbox',
      settings: 'Settings'
    },
    dashboard: {
      greetingMorning: 'Good morning',
      greetingAfternoon: 'Good afternoon',
      greetingEvening: 'Good evening',
      greetingNight: 'Burning the night oil',
      subtitle: 'Keep the rhythm — every session compounds.',
      statTotal: 'Total transcriptions',
      statStreak: 'Practice streak',
      statPoints: 'Study points',
      statUnitTimes: 'times',
      statUnitDays: 'days',
      statUnitPoints: 'pts',
      sectionModules: 'Modules',
      sectionWeek: 'This week',
      sectionRecent: 'Recent activity',
      sectionStarJar: 'Star jar',
      recentEmpty: 'No sessions yet — transcribe an audio file to begin.',
      weekEmpty: 'Nothing drawn for this week yet.',
      starJarHint: 'Each transcription or practice drops an origami star into the jar.',
      cardTeleprompter: 'Karaoke-style read-along with your audio',
      cardRecognize: 'Local STT / OCR transcription',
      cardCalendar: 'Activity heatmap and points trend',
      cardToolbox: 'Convert / extract audio / trim'
    },
    player: {
      play: 'Play',
      pause: 'Pause',
      back5: 'Back 5 seconds',
      forward5: 'Forward 5 seconds',
      speed: 'Playback speed',
      volume: 'Volume',
      modeKaraoke: 'Karaoke',
      modeLine: 'Line',
      modeScroll: 'Scroll',
      fontSize: 'Font size',
      scrollSpeed: 'Scroll speed',
      focusMode: 'Focus mode'
    },
    teleprompter: {
      openMedia: 'Open media',
      importTranscript: 'Import transcript',
      dropHint: 'Drop an audio or video file here, or pick one below',
      supportedFormats: 'Supports MP3 / WAV / FLAC / OGG / M4A / AAC / MP4 / WebM / MOV',
      emptyTitle: 'Open a media file to start shadowing',
      loadedHint: 'Import a transcript and karaoke lines will appear here',
      errorDismiss: 'Dismiss',
      enginePcm: 'PCM engine: changing speed shifts pitch',
      calibrate: 'Offset calibration',
      calReset: 'Reset',
      offsetHint: 'Nudge highlight timing in ms (positive = earlier)',
      imported: 'Transcript imported',
      exportLabel: 'Export',
      exportSrt: 'SRT subtitles',
      exportVtt: 'VTT subtitles',
      exportJson: 'JSON document',
      exportSaved: 'Exported',
      exportFailed: 'Export failed',
      dropError: 'Could not read the dropped file path - use "Open media" instead',
      practiceDone: 'Practice complete +1',
      practiceHint: 'Listening 80% of the track marks it complete',
      wordEditor: {
        title: 'Edit word',
        mergeNext: 'Merge next',
        splitWord: 'Split',
        applyEdit: 'Apply',
        cancelEdit: 'Cancel'
      }
    },
    recognize: {
      title: 'ASR Studio',
      dropHint: 'Drop an audio, video, image or text file here, or click to pick one',
      formatsLine:
        'Audio (mp3 wav flac ape m4a…) · Video (mp4 mkv mov webm…) · Images (png jpg webp…) · Text (txt md json srt vtt)',
      chooseFile: 'Choose file',
      fileClear: 'Remove file',
      dropError: 'Could not read the dropped file path - use "Choose file" instead',
      enginesLoading: 'Loading engines…',
      unavailable: 'unavailable',
      modelHint:
        'Engine model is not ready — download or import it under Settings → Models (settings is a placeholder for now).',
      modelHintAction: 'Open settings',
      start: 'Start recognition',
      cancel: 'Cancel',
      running: 'Recognition running',
      errorDismiss: 'Dismiss',
      options: {
        engine: 'Engine',
        language: 'Language',
        backend: 'Backend',
        outputs: 'Output formats',
        allFormats: 'All',
        swDiarize: 'Speaker diarization',
        diarizeHint: 'Requires quality engine (later plan)',
        swTimestamps: 'Timestamps',
        swUncertain: 'Mark uncertain content',
        swPunct: 'Restore punctuation',
        swNormalize: 'Text normalization'
      },
      backend: {
        auto: 'Auto',
        text: 'Transcript text',
        stt: 'STT / ASR',
        ocr: 'OCR'
      },
      lang: {
        auto: 'Auto',
        zh: '中文',
        en: 'English',
        ja: '日本語',
        ko: '한국어',
        fr: 'Français',
        de: 'Deutsch',
        es: 'Español',
        ru: 'Русский'
      },
      result: {
        title: 'Recognition result',
        engine: 'Engine',
        language: 'Language',
        duration: 'Duration',
        wordCount: 'Words',
        fingerprint: 'Fingerprint',
        materialNew: 'New material',
        materialExisting: 'Existing material',
        outputs: 'Output files',
        outputsEmpty: 'No exported files',
        reveal: 'Reveal',
        noTranscript: 'Transcript unavailable',
        segmentText: 'Segment text',
        segmentStart: 'Start (s)',
        segmentEnd: 'End (s)',
        recognizeAgain: 'Recognize another'
      },
      sendToTeleprompter: 'Send to teleprompter',
      ttsThenPractice: 'Synthesize with TTS to practice',
      openOnly: 'Open teleprompter only',
      mediaUnavailable: 'Media unavailable — opening the transcript only',
      editSegment: 'Edit',
      applyEdit: 'Apply',
      cancelEdit: 'Cancel',
      phase: {
        preprocess: 'Preprocessing',
        recognize: 'Recognizing',
        post: 'Post-processing',
        write: 'Writing outputs',
        done: 'Done',
        error: 'Failed'
      },
      toast: {
        done: 'Saved to recognition records',
        duplicate: 'Same text already exists — this run only logs an activity',
        canceled: 'Canceled'
      }
    },
    settings: {
      title: 'Settings',
      appearance: 'Appearance',
      language: 'Language',
      storage: 'Storage',
      models: 'Models',
      logs: 'Logs'
    }
  }
}

export default enUS
