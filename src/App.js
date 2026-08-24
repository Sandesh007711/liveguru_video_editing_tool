import React, { useEffect, useState, useMemo } from 'react';
import './App.css';
import * as XLSX from 'xlsx';

// Parse time string (HH:MM:SS,mmm) and convert to total seconds
const parseTimeToSeconds = (timeString) => {
  const [time] = timeString.split(',');
  const [hours, minutes, seconds] = time.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
};

// Parse SRT content and extract BOTH start and end timestamps.
// The selected offset is applied to both values.
const parseSRT = (content, secondsToSubtract) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const timestamps = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // Check if line contains timestamp:
    // 00:00:00,000 --> 00:00:00,000
    if (line.includes('-->')) {
      const [startTime, endTime] = line.split('-->').map(t => t.trim());

      // Convert both SRT times to seconds and apply the same offset.
      const startSeconds = Math.max(
        0,
        parseTimeToSeconds(startTime) - secondsToSubtract
      );

      const endSeconds = Math.max(
        startSeconds,
        parseTimeToSeconds(endTime) - secondsToSubtract
      );

      // Get the subtitle text (next lines until empty line)
      let subtitleText = '';
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== '') {
        subtitleText += lines[j].trim() + ' ';
        j++;
      }

      // Remove HTML tags for display
      subtitleText = subtitleText.replace(/<[^>]*>/g, '').trim();

      if (subtitleText) {
        timestamps.push({
          startSeconds,
          endSeconds,
          text: subtitleText.substring(0, 100)
        });
      }
    }
  }

  return timestamps;
};

// Extract YouTube video ID from various YouTube URL formats
const extractYoutubeId = (url) => {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
    /^([a-zA-Z0-9_-]{11})$/ // Direct video ID
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1];
  }

  return null;
};

// Format seconds to HH:MM:SS
const formatTime = (totalSeconds) => {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const formatSrtTime = (totalMilliseconds) => {
  const hours = Math.floor(totalMilliseconds / 3600000);
  const minutes = Math.floor((totalMilliseconds % 3600000) / 60000);
  const seconds = Math.floor((totalMilliseconds % 60000) / 1000);
  const milliseconds = totalMilliseconds % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(milliseconds).padStart(3, '0')}`;
};

const formatTimecode = (totalSeconds) => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const parseFrameTimecodeToSeconds = (timecode, fps = 30) => {
  const parts = timecode.split(':').map(Number);

  if (parts.length === 4) {
    const [hours, minutes, seconds, frames] = parts;
    return hours * 3600 + minutes * 60 + seconds + frames / fps;
  }

  if (parts.length === 3) {
    const [hours, minutes, seconds] = parts;
    return hours * 3600 + minutes * 60 + seconds;
  }

  return 0;
};

const parseEdlContent = (content, totalVideoTime, outroDuration) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const chapterRows = [];
  const eventLinePattern = /^\s*\d+\s+\d+\s+V\s+C\s+(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)/;
  const markerPattern = /\|M:([^|]+?)(?:\s*\|D:|\s*$)/;

  for (let i = 0; i < lines.length; i++) {
    const eventMatch = lines[i].match(eventLinePattern);
    if (!eventMatch) {
      continue;
    }

    const markerLine = lines[i + 1] || '';
    const markerMatch = markerLine.match(markerPattern);
    const chapterName = markerMatch ? markerMatch[1].trim() : `Chapter ${chapterRows.length + 1}`;

    chapterRows.push({
      chapterName,
      startSeconds: parseFrameTimecodeToSeconds(eventMatch[3]),
    });
  }

  if (chapterRows.length === 0 || !totalVideoTime) {
    return [];
  }

  const totalSeconds = parseFrameTimecodeToSeconds(totalVideoTime);
  const outroSeconds = parseFrameTimecodeToSeconds(outroDuration);

  return chapterRows.map((row, index) => {
    const startSeconds = Math.floor(row.startSeconds);
    const endSeconds = index < chapterRows.length - 1
      ? Math.max(startSeconds, Math.floor(chapterRows[index + 1].startSeconds) - 1)
      : Math.max(startSeconds, Math.floor(totalSeconds - outroSeconds));

    return {
      chapterName: row.chapterName,
      startTime: formatTimecode(startSeconds),
      endTime: formatTimecode(endSeconds),
    };
  });
};

const buildSrtFromText = (content, durationSeconds) => {
  const lines = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const blocks = [];
  let currentBlock = [];

  for (const line of lines) {
    const startsNewBlock = line.startsWith('"') && currentBlock.length > 0;

    if (startsNewBlock) {
      blocks.push(currentBlock.join('\n'));
      currentBlock = [line];
    } else {
      currentBlock.push(line);
    }
  }

  if (currentBlock.length > 0) {
    blocks.push(currentBlock.join('\n'));
  }

  const normalizeBlockText = (block) => {
    const trimmed = block.trim();

    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
      return trimmed.slice(1, -1).trim();
    }

    return trimmed;
  };

  return blocks.map((text, index) => {
    const normalizedText = normalizeBlockText(text);
    const startMs = index * durationSeconds * 1000;
    const endMs = (index + 1) * durationSeconds * 1000;

    return {
      index: index + 1,
      start: formatSrtTime(startMs),
      end: formatSrtTime(endMs),
      text: normalizedText,
    };
  });
};

function App() {
  const [activeTool, setActiveTool] = useState('timestamps');
  const [srtFile, setSrtFile] = useState(null);
  const [srtContent, setSrtContent] = useState('');
  const [youtubeLink, setYoutubeLink] = useState('');
  const [timestamps, setTimestamps] = useState([]);
  const [timestampError, setTimestampError] = useState('');
  const [plainText, setPlainText] = useState('');
  const [srtDuration, setSrtDuration] = useState(15);
  const [textError, setTextError] = useState('');
  const [generatedTextSrt, setGeneratedTextSrt] = useState([]);
  const [generatedTextSrtContent, setGeneratedTextSrtContent] = useState('');
  const [subtractSeconds, setSubtractSeconds] = useState(3);
  const [isExcelDownloading, setIsExcelDownloading] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const exportColumns = [
    { key: 'srNo', label: 'Sr. No.' },
    { key: 'startTime', label: 'Start Time' },
    { key: 'startLink', label: 'Start Link' },
    { key: 'endTime', label: 'End Time' },
    { key: 'endLink', label: 'End Link' },
    { key: 'subtitle', label: 'Subtitle Text' }
  ];
  const [selectedExportColumns, setSelectedExportColumns] = useState(
    exportColumns.map((column) => column.key)
  );
  const [exportRangeStart, setExportRangeStart] = useState(1);
  const [exportRangeEnd, setExportRangeEnd] = useState(0);
  const [isSrtDownloading, setIsSrtDownloading] = useState(false);
  const [edlFile, setEdlFile] = useState(null);
  const [edlContent, setEdlContent] = useState('');
  const [totalVideoTime, setTotalVideoTime] = useState('');
  const [edlError, setEdlError] = useState('');
  const [edlRows, setEdlRows] = useState([]);
  const [isEdlDownloading, setIsEdlDownloading] = useState(false);
  const [isSheetCopying, setIsSheetCopying] = useState(false);
  const outroDuration = '00:00:26:44';
  const subtractLabel = `${subtractSeconds} second${subtractSeconds === 1 ? '' : 's'}`;
  const durationOptions = [5, 10, 15, 20, 25, 30];

  // Handle file upload
  const handleFileUpload = (event) => {
    const file = event.target.files[0];
    if (file) {
      if (!file.name.endsWith('.srt')) {
        setTimestampError('Please upload a valid SRT file');
        return;
      }
      
      setSrtFile(file);
      setTimestampError('');
      
      const reader = new FileReader();
      reader.onload = (e) => {
        const content = e.target.result;
        setSrtContent(content);
        const parsedTimestamps = parseSRT(content, subtractSeconds);
        setTimestamps(parsedTimestamps);
      };
      reader.readAsText(file);
    }
  };

  useEffect(() => {
    if (!srtContent) return;

    const parsedTimestamps = parseSRT(srtContent, subtractSeconds);
    setTimestamps(parsedTimestamps);
  }, [srtContent, subtractSeconds]);

  // Keep the export range synchronized with the number of names/timestamps.
  useEffect(() => {
    if (timestamps.length === 0) {
      setExportRangeStart(1);
      setExportRangeEnd(0);
      return;
    }

    setExportRangeStart((current) => Math.min(Math.max(1, current), timestamps.length));
    setExportRangeEnd((current) => {
      if (!current || current < 1 || current > timestamps.length) return timestamps.length;
      return current;
    });
  }, [timestamps.length]);

  const handleGenerateTextSrt = () => {
    const entries = buildSrtFromText(plainText, srtDuration);

    if (entries.length === 0) {
      setTextError('Enter text blocks to generate an SRT file.');
      setGeneratedTextSrt([]);
      setGeneratedTextSrtContent('');
      return;
    }

    setTextError('');
    setGeneratedTextSrt(entries);
    setGeneratedTextSrtContent(
      entries.map((entry) => `${entry.index}\n${entry.start} --> ${entry.end}\n${entry.text}`).join('\n\n')
    );
  };

  // Generate YouTube timestamp links using useMemo to prevent infinite re-renders
  const links = useMemo(() => {
    if (!youtubeLink || timestamps.length === 0) {
      return null;
    }
    
    const videoId = extractYoutubeId(youtubeLink);
    if (!videoId) {
      return null;
    }
    
    return timestamps.map((ts) => ({
      ...ts,
      startLink: `https://youtu.be/${videoId}?t=${ts.startSeconds}`,
      endLink: `https://youtu.be/${videoId}?t=${ts.endSeconds}`
    }));
  }, [youtubeLink, timestamps]);

  // Export selected timestamp columns to Excel
  const toggleExportColumn = (columnKey) => {
    setSelectedExportColumns((current) =>
      current.includes(columnKey)
        ? current.filter((key) => key !== columnKey)
        : [...current, columnKey]
    );
  };

  const selectAllExportColumns = () => {
    setSelectedExportColumns(exportColumns.map((column) => column.key));
  };

  const clearExportColumns = () => {
    setSelectedExportColumns([]);
  };

  const selectAllExportRows = () => {
    if (timestamps.length === 0) return;
    setExportRangeStart(1);
    setExportRangeEnd(timestamps.length);
  };

  const exportRangeIsValid =
    timestamps.length > 0 &&
    Number.isInteger(Number(exportRangeStart)) &&
    Number.isInteger(Number(exportRangeEnd)) &&
    Number(exportRangeStart) >= 1 &&
    Number(exportRangeEnd) <= timestamps.length &&
    Number(exportRangeStart) <= Number(exportRangeEnd);

  const generateExcelFile = () => {
    if (!links || selectedExportColumns.length === 0 || !exportRangeIsValid) return;

    setIsExcelDownloading(true);

    const startIndex = Number(exportRangeStart) - 1;
    const endIndex = Number(exportRangeEnd);
    const selectedLinks = links.slice(startIndex, endIndex);

    const excelData = selectedLinks.map((item, relativeIndex) => {
      const index = startIndex + relativeIndex;
      const row = {};
      const values = {
        srNo: index + 1,
        startTime: formatTime(item.startSeconds),
        startLink: item.startLink,
        endTime: formatTime(item.endSeconds),
        endLink: item.endLink,
        subtitle: item.text
      };

      exportColumns.forEach((column) => {
        if (selectedExportColumns.includes(column.key)) {
          row[column.label] = values[column.key];
        }
      });

      return row;
    });

    const worksheet = XLSX.utils.json_to_sheet(excelData);
    worksheet['!cols'] = selectedExportColumns.map((key) => {
      if (key === 'srNo') return { wch: 8 };
      if (key === 'subtitle') return { wch: 60 };
      if (key.includes('Link')) return { wch: 52 };
      return { wch: 16 };
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Timestamps');

    const fileName = `LiveGuru_Timestamps_${new Date().toISOString().split('T')[0]}.xlsx`;
    XLSX.writeFile(workbook, fileName);

    setIsExportMenuOpen(false);
    window.setTimeout(() => {
      setIsExcelDownloading(false);
    }, 300);
  };

  // Copy single link to clipboard
  const copyLink = (link) => {
    navigator.clipboard.writeText(link).then(() => {
      alert('Link copied to clipboard!');
    });
  };

  const downloadSrtFile = () => {
    const content = generatedTextSrtContent.trim();

    if (!content) {
      setTextError('Click Generate first to build the SRT preview.');
      return;
    }

    setTextError('');
    setIsSrtDownloading(true);

    const blob = new Blob([content + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `LiveGuru_Text_${new Date().toISOString().split('T')[0]}.srt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    window.setTimeout(() => {
      setIsSrtDownloading(false);
    }, 300);
  };

  const handleEdlUpload = (event) => {
    const file = event.target.files[0];

    if (!file) {
      return;
    }

    if (!file.name.toLowerCase().endsWith('.edl')) {
      setEdlError('Please upload a valid EDL file.');
      return;
    }

    setEdlFile(file);
    setEdlError('');

    const reader = new FileReader();
    reader.onload = (e) => {
      setEdlContent(e.target.result);
    };
    reader.readAsText(file);
  };

  const handleParseEdl = () => {
    if (!edlContent) {
      setEdlError('Upload an EDL file first.');
      return;
    }

    if (!totalVideoTime) {
      setEdlError('Enter the total video time before parsing.');
      return;
    }

    const parsedRows = parseEdlContent(edlContent, totalVideoTime, outroDuration);

    if (parsedRows.length === 0) {
      setEdlError('No chapter rows were found in the EDL file.');
      setEdlRows([]);
      return;
    }

    setEdlError('');
    setEdlRows(parsedRows);
  };

  const edlSheetText = useMemo(() => {
    if (edlRows.length === 0) {
      return '';
    }

    const lines = [
      ['Chapters', 'Start Time', 'End Time'].join('\t'),
      ...edlRows.map((row) => [row.chapterName, row.startTime, row.endTime].join('\t')),
    ];

    return lines.join('\n');
  }, [edlRows]);

  const downloadEdlExcel = () => {
    if (edlRows.length === 0) {
      setEdlError('Parse the EDL file before exporting.');
      return;
    }

    setIsEdlDownloading(true);

    const excelData = edlRows.map((row) => ({
      Chapters: row.chapterName,
      'Start Time': row.startTime,
      'End Time': row.endTime,
    }));

    const worksheet = XLSX.utils.json_to_sheet(excelData);
    worksheet['!cols'] = [
      { wch: 32 },
      { wch: 14 },
      { wch: 14 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Chapters');

    const fileName = `LiveGuru_EDL_Chapters_${new Date().toISOString().split('T')[0]}.xlsx`;
    XLSX.writeFile(workbook, fileName);

    window.setTimeout(() => {
      setIsEdlDownloading(false);
    }, 300);
  };

  const copyEdlToGoogleSheets = async () => {
    if (edlRows.length === 0) {
      setEdlError('Parse the EDL file before copying to Google Sheets.');
      return;
    }

    setIsSheetCopying(true);

    try {
      await navigator.clipboard.writeText(edlSheetText + '\n');
      alert('Copied in Google Sheets format. Paste it directly into Google Sheets.');
    } catch (error) {
      setEdlError('Clipboard access failed. Use Excel export instead.');
    } finally {
      window.setTimeout(() => {
        setIsSheetCopying(false);
      }, 300);
    }
  };

  return (
    <div className="App">
      <div className="container app-layout">
        <aside className="side-menu">
          <div className="side-menu-brand">
            <div className="logo-container side-logo">
              <img src={process.env.PUBLIC_URL + '/logo.svg'} alt="LiveGuru Logo" />
            </div>
            <div>
              <h1>LIVEGURU</h1>
              <div className="brand-tagline">liveguru.app</div>
            </div>
          </div>

          <button
            type="button"
            className={`menu-item ${activeTool === 'timestamps' ? 'active' : ''}`}
            onClick={() => setActiveTool('timestamps')}
          >
            <span className="menu-item-icon">⏱️</span>
            <span>
              <strong>SRT to timestamps</strong>
              <small>Generate YouTube links from subtitle files</small>
            </span>
          </button>

          <button
            type="button"
            className={`menu-item ${activeTool === 'textToSrt' ? 'active' : ''}`}
            onClick={() => setActiveTool('textToSrt')}
          >
            <span className="menu-item-icon">📝</span>
            <span>
              <strong>Text to SRT</strong>
              <small>Create an SRT file from plain text</small>
            </span>
          </button>

          <button
            type="button"
            className={`menu-item ${activeTool === 'edlToExcel' ? 'active' : ''}`}
            onClick={() => setActiveTool('edlToExcel')}
          >
            <span className="menu-item-icon">📊</span>
            <span>
              <strong>EDL to Excel</strong>
              <small>Convert EDL markers into chapter rows</small>
            </span>
          </button>

          <div className="side-menu-card">
            <span className="eyebrow">Active mode</span>
            <strong>
              {activeTool === 'timestamps'
                ? 'Timestamp builder'
                : activeTool === 'textToSrt'
                  ? 'Text to SRT'
                  : 'EDL to Excel'}
            </strong>
            <p>
              {activeTool === 'timestamps'
                ? 'Use a subtitle file, offset setting, and YouTube URL.'
                : activeTool === 'textToSrt'
                  ? 'Paste names or text, choose a duration, and export an SRT file.'
                  : 'Upload an EDL, set the total video time, and export chapter rows.'}
            </p>
          </div>
        </aside>

        <main className="main-pane">
          {activeTool === 'timestamps' ? (
            <>
              <div className="hero-banner">
                <div className="hero-copy">
                  <span className="eyebrow">SRT to YouTube timestamps</span>
                  <h1>Chapter links</h1>
                  <p className="subtitle">Turn subtitle start and end times into clickable YouTube links with a customizable offset.</p>
                </div>
                <div className="hero-spotlight">
                  <div className="hero-stat">
                    <span className="hero-stat-label">Offset</span>
                    <strong>{subtractLabel}</strong>
                  </div>
                  <div className="hero-stat">
                    <span className="hero-stat-label">Output</span>
                    <strong>Start + End links</strong>
                  </div>
                </div>
              </div>

              <div className="control-panel">
                <div className="control-panel-header">
                  <div>
                    <h2>Timestamp workspace</h2>
                    <p>Upload an SRT file, choose your offset, and paste the source video link. Both start and end links are generated.</p>
                  </div>
                  <div className="subtract-chip">-{subtractLabel}</div>
                </div>

                <div className="upload-section">
                  <div className="input-group">
                    <label htmlFor="srt-upload" className="file-label">
                      <span className="icon">📄</span>
                      <span className="file-label-text">{srtFile ? srtFile.name : 'Choose SRT File'}</span>
                    </label>
                    <input
                      id="srt-upload"
                      type="file"
                      accept=".srt"
                      onChange={handleFileUpload}
                      className="file-input"
                    />
                  </div>

                  <div className="input-group">
                    <label htmlFor="subtract-seconds" className="select-label">
                      Time offset
                    </label>
                    <select
                      id="subtract-seconds"
                      value={subtractSeconds}
                      onChange={(e) => setSubtractSeconds(Number(e.target.value))}
                      className="select-input"
                    >
                      {[0, 1, 2, 3, 4, 5].map((value) => (
                        <option key={value} value={value}>
                          Subtract {value} second{value === 1 ? '' : 's'}
                        </option>
                      ))}
                    </select>
                    <div className="select-hint">Current offset: <strong>{subtractLabel}</strong></div>
                  </div>

                  <div className="input-group">
                    <input
                      type="text"
                      placeholder="Enter YouTube link (e.g., https://youtu.be/pCtU2FkLp0c)"
                      value={youtubeLink}
                      onChange={(e) => setYoutubeLink(e.target.value)}
                      className="text-input"
                    />
                  </div>
                </div>
              </div>

              {timestampError && (
                <div className="error-message">
                  ⚠️ {timestampError}
                </div>
              )}

              {timestamps.length > 0 && youtubeLink && (
                <>
                  {!extractYoutubeId(youtubeLink) && (
                    <div className="error-message">
                      ⚠️ Invalid YouTube link
                    </div>
                  )}

                  {links && (
                    <div className="results-section">
                      <div className="results-header">
                        <h2>Generated Timestamps ({timestamps.length})</h2>
                        <div className="export-control">
                          <button
                            type="button"
                            className="copy-all-btn export-trigger"
                            onClick={() => setIsExportMenuOpen((open) => !open)}
                            disabled={isExcelDownloading}
                          >
                            {isExcelDownloading ? (
                              <span className="button-loader" aria-label="Downloading Excel" />
                            ) : (
                              <>📊 Export <span className="export-chevron">▾</span></>
                            )}
                          </button>

                          {isExportMenuOpen && (
                            <div className="export-menu">
                              <div className="export-menu-header">
                                <div>
                                  <strong>Custom Export</strong>
                                  <span>Select columns for Excel</span>
                                </div>
                                <button
                                  type="button"
                                  className="export-close"
                                  onClick={() => setIsExportMenuOpen(false)}
                                  aria-label="Close export menu"
                                >
                                  ×
                                </button>
                              </div>

                              <div className="export-quick-actions">
                                <button type="button" onClick={selectAllExportColumns}>All columns</button>
                                <button type="button" onClick={clearExportColumns}>Clear columns</button>
                                <button type="button" onClick={selectAllExportRows}>All names</button>
                              </div>

                              <div className="export-range">
                                <div className="export-range-title">
                                  <strong>Names to export</strong>
                                  <span>Choose a range or export all</span>
                                </div>
                                <div className="export-range-fields">
                                  <label>
                                    <span>From</span>
                                    <input
                                      type="number"
                                      min="1"
                                      max={timestamps.length || 1}
                                      value={exportRangeStart}
                                      onChange={(e) => setExportRangeStart(e.target.value === '' ? '' : Number(e.target.value))}
                                    />
                                  </label>
                                  <span className="export-range-dash">–</span>
                                  <label>
                                    <span>To</span>
                                    <input
                                      type="number"
                                      min="1"
                                      max={timestamps.length || 1}
                                      value={exportRangeEnd}
                                      onChange={(e) => setExportRangeEnd(e.target.value === '' ? '' : Number(e.target.value))}
                                    />
                                  </label>
                                </div>
                                <div className={`export-range-summary ${exportRangeIsValid ? '' : 'invalid'}`}>
                                  {exportRangeIsValid
                                    ? `Exporting names ${exportRangeStart}–${exportRangeEnd} of ${timestamps.length}`
                                    : `Enter a valid range from 1 to ${timestamps.length}`}
                                </div>
                              </div>

                              <div className="export-options">
                                {exportColumns.map((column) => (
                                  <label key={column.key} className="export-option">
                                    <input
                                      type="checkbox"
                                      checked={selectedExportColumns.includes(column.key)}
                                      onChange={() => toggleExportColumn(column.key)}
                                    />
                                    <span>{column.label}</span>
                                  </label>
                                ))}
                              </div>

                              <div className="export-menu-footer">
                                <span>{selectedExportColumns.length} of {exportColumns.length} selected</span>
                                <button
                                  type="button"
                                  className="custom-export-btn"
                                  onClick={generateExcelFile}
                                  disabled={selectedExportColumns.length === 0 || !exportRangeIsValid || isExcelDownloading}
                                >
                                  ⬇️ Export {exportRangeIsValid ? `${exportRangeEnd - exportRangeStart + 1} Names` : 'Excel'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="timestamps-list">
                        {links.map((item, index) => (
                          <div key={index} className="timestamp-item">
                            <div className="timestamp-info">
                              <span className="timestamp-number">#{index + 1}</span>

                              <div className="timestamp-range">
                                <div className="timestamp-point">
                                  <span className="timestamp-label">START</span>
                                  <span className="timestamp-time">
                                    {formatTime(item.startSeconds)}
                                  </span>
                                </div>

                                <span className="timestamp-arrow">→</span>

                                <div className="timestamp-point">
                                  <span className="timestamp-label end-label">END</span>
                                  <span className="timestamp-time end-time">
                                    {formatTime(item.endSeconds)}
                                  </span>
                                </div>
                              </div>

                              <span className="timestamp-text">{item.text}</span>
                            </div>

                            <div className="timestamp-actions">
                              <a
                                href={item.startLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="open-btn"
                              >
                                ▶️ Start
                              </a>
                              <button
                                onClick={() => copyLink(item.startLink)}
                                className="copy-btn"
                              >
                                📋 Start
                              </button>

                              <a
                                href={item.endLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="end-open-btn"
                              >
                                ⏹️ End
                              </a>
                              <button
                                onClick={() => copyLink(item.endLink)}
                                className="end-copy-btn"
                              >
                                📋 End
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {timestamps.length === 0 && srtFile && (
                <div className="info-message">
                  ℹ️ No timestamps found in the SRT file
                </div>
              )}
            </>
          ) : activeTool === 'textToSrt' ? (
            <>
              <div className="hero-banner text-hero">
                <div className="hero-copy">
                  <span className="eyebrow">Text to SRT</span>
                  <h1>Subtitle generator</h1>
                  <p className="subtitle">Paste names or plain text, choose a fixed duration, preview the SRT, and download it.</p>
                </div>
                <div className="hero-spotlight">
                  <div className="hero-stat">
                    <span className="hero-stat-label">Duration</span>
                    <strong>{srtDuration} seconds</strong>
                  </div>
                  <div className="hero-stat">
                    <span className="hero-stat-label">Blocks</span>
                    <strong>{generatedTextSrt.length}</strong>
                  </div>
                </div>
              </div>

              <div className="control-panel">
                <div className="control-panel-header">
                  <div>
                    <h2>Text to SRT workspace</h2>
                    <p>Type text or names, select a duration, then preview and download the SRT file.</p>
                  </div>
                  <div className="subtract-chip">{srtDuration}s each</div>
                </div>

                <div className="upload-section">
                  <div className="input-group">
                    <label htmlFor="plain-text" className="select-label">
                      Plain text input
                    </label>
                    <textarea
                      id="plain-text"
                      className="plain-textarea"
                      value={plainText}
                      onChange={(e) => setPlainText(e.target.value)}
                      placeholder={'Kaushal\nRajni Bhatia, Deepanshu Bhatia, Shivaay Bajaj and Samridhi Bajaj'}
                      rows={6}
                    />
                    <div className="select-hint">Use blank lines to split subtitle blocks. Surround a block with quotes if you paste it as quoted text.</div>
                  </div>

                  <div className="input-row">
                    <div className="input-group">
                      <label htmlFor="srt-duration" className="select-label">
                        Duration per subtitle
                      </label>
                      <select
                        id="srt-duration"
                        value={srtDuration}
                        onChange={(e) => setSrtDuration(Number(e.target.value))}
                        className="select-input"
                      >
                        {durationOptions.map((value) => (
                          <option key={value} value={value}>
                            {value} seconds
                          </option>
                        ))}
                      </select>
                    </div>

                    <button type="button" onClick={handleGenerateTextSrt} className="generate-btn">
                      ⚡ Generate
                    </button>

                    <button type="button" onClick={downloadSrtFile} className="download-btn" disabled={isSrtDownloading}>
                      {isSrtDownloading ? (
                        <span className="button-loader" aria-label="Downloading SRT" />
                      ) : (
                        '⬇️ Download SRT'
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {textError && (
                <div className="error-message">
                  ⚠️ {textError}
                </div>
              )}

              <div className="preview-section">
                <div className="results-header preview-header">
                  <h2>Preview</h2>
                  <span className="preview-badge">{generatedTextSrt.length} block{generatedTextSrt.length === 1 ? '' : 's'}</span>
                </div>

                <div className="preview-card">
                  {generatedTextSrtContent ? (
                    <pre className="srt-preview">{generatedTextSrtContent}</pre>
                  ) : (
                    <div className="empty-preview">
                      Click Generate to see the SRT preview.
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="hero-banner edl-hero">
                <div className="hero-copy">
                  <span className="eyebrow">EDL to Excel</span>
                  <h1>Chapter exporter</h1>
                  <p className="subtitle">Upload an EDL file, enter the total video time, and generate chapter rows for Excel or Google Sheets.</p>
                </div>
                <div className="hero-spotlight">
                  <div className="hero-stat">
                    <span className="hero-stat-label">Outro</span>
                    <strong>{outroDuration}</strong>
                  </div>
                  <div className="hero-stat">
                    <span className="hero-stat-label">Rows</span>
                    <strong>{edlRows.length}</strong>
                  </div>
                </div>
              </div>

              <div className="control-panel">
                <div className="control-panel-header">
                  <div>
                    <h2>EDL workspace</h2>
                    <p>Upload the EDL file, enter total duration, then parse and export the chapter list.</p>
                  </div>
                  <div className="subtract-chip">Outro {outroDuration}</div>
                </div>

                <div className="upload-section">
                  <div className="input-group">
                    <label htmlFor="edl-upload" className="file-label">
                      <span className="icon">📁</span>
                      <span className="file-label-text">{edlFile ? edlFile.name : 'Choose EDL File'}</span>
                    </label>
                    <input
                      id="edl-upload"
                      type="file"
                      accept=".edl"
                      onChange={handleEdlUpload}
                      className="file-input"
                    />
                  </div>

                  <div className="input-group">
                    <label htmlFor="total-video-time" className="select-label">
                      Total video time
                    </label>
                    <input
                      id="total-video-time"
                      type="text"
                      value={totalVideoTime}
                      onChange={(e) => setTotalVideoTime(e.target.value)}
                      className="text-input"
                      placeholder="HH:MM:SS:FF or HH:MM:SS"
                    />
                    <div className="select-hint">The last chapter end time is total video time minus the fixed outro duration.</div>
                  </div>

                  <div className="input-row">
                    <button type="button" onClick={handleParseEdl} className="generate-btn">
                      ✨ Parse EDL
                    </button>
                    <button type="button" onClick={copyEdlToGoogleSheets} className="download-btn" disabled={isSheetCopying}>
                      {isSheetCopying ? <span className="button-loader" aria-label="Copying to Google Sheets" /> : '📋 Copy for Google Sheets'}
                    </button>
                    <button type="button" onClick={downloadEdlExcel} className="download-btn" disabled={isEdlDownloading}>
                      {isEdlDownloading ? <span className="button-loader" aria-label="Downloading Excel" /> : '📊 Export to Excel'}
                    </button>
                  </div>
                </div>
              </div>

              {edlError && (
                <div className="error-message">
                  ⚠️ {edlError}
                </div>
              )}

              <div className="preview-section">
                <div className="results-header preview-header">
                  <h2>Preview</h2>
                  <span className="preview-badge">{edlRows.length} chapter{edlRows.length === 1 ? '' : 's'}</span>
                </div>

                <div className="preview-card table-preview-card">
                  {edlRows.length > 0 ? (
                    <table className="chapter-table">
                      <thead>
                        <tr>
                          <th>Chapters</th>
                          <th>Start Time</th>
                          <th>End Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {edlRows.map((row, index) => (
                          <tr key={`${row.chapterName}-${index}`}>
                            <td>{row.chapterName}</td>
                            <td>{row.startTime}</td>
                            <td>{row.endTime}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="empty-preview">
                      Parse the EDL file to see the chapter table.
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
      
      <footer className="footer">
        <p>Powered by <a href="https://liveguru.app" target="_blank" rel="noopener noreferrer">liveguru.app</a></p>
      </footer>
    </div>
  );
}

export default App;
