import { getRuntimeMcpServerConfig } from '../ipc/settings-ipc.js';
import { callRemoteMcpTool } from './mcp-client.js';

export type ToolResult =
  | {
      handled: true;
      answer: string;
      toolName: string;
      synthesize?: boolean;
    }
  | {
      handled: false;
    };

type AgentTool = {
  name: string;
  canHandle: (prompt: string) => boolean;
  run: (prompt: string) => Promise<string> | string;
};

type GeoResult = {
  results?: Array<{
    name: string;
    country?: string;
    admin1?: string;
    latitude: number;
    longitude: number;
    timezone?: string;
  }>;
};

type NominatimResult = Array<{
  display_name: string;
  lat: string;
  lon: string;
}>;

type WeatherResult = {
  current?: {
    time: string;
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    precipitation: number;
    weather_code: number;
    wind_speed_10m: number;
  };
  current_units?: Record<string, string>;
  daily?: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: number[];
    weather_code: number[];
  };
};

const knownLocations: Record<string, { name: string; latitude: number; longitude: number; timezone: string }> = {
  广州: { name: '广州', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  广州市: { name: '广州', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  娄底: { name: '娄底', latitude: 27.7186, longitude: 112.0015, timezone: 'Asia/Shanghai' },
  娄底市: { name: '娄底', latitude: 27.7186, longitude: 112.0015, timezone: 'Asia/Shanghai' },
  深圳: { name: '深圳', latitude: 22.5431, longitude: 114.0579, timezone: 'Asia/Shanghai' },
  北京: { name: '北京', latitude: 39.9042, longitude: 116.4074, timezone: 'Asia/Shanghai' },
  上海: { name: '上海', latitude: 31.2304, longitude: 121.4737, timezone: 'Asia/Shanghai' },
  东京: { name: '东京', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  Tokyo: { name: '东京', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  London: { name: '伦敦', latitude: 51.5072, longitude: -0.1276, timezone: 'Europe/London' },
  伦敦: { name: '伦敦', latitude: 51.5072, longitude: -0.1276, timezone: 'Europe/London' },
  'New York': { name: '纽约', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' },
  纽约: { name: '纽约', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' }
};

const pinyinAliases: Record<string, string> = {
  娄底: 'Loudi',
  娄底市: 'Loudi',
  广州: 'Guangzhou',
  广州市: 'Guangzhou',
  深圳: 'Shenzhen',
  北京: 'Beijing',
  上海: 'Shanghai',
  东京: 'Tokyo',
  伦敦: 'London',
  纽约: 'New York'
};

const tools: AgentTool[] = [
  {
    name: 'weather',
    canHandle: (prompt) => /天气|气温|温度|下雨|降雨|湿度|风速|穿什么|weather|forecast|temperature/i.test(prompt),
    run: getWeatherAnswer
  },
  {
    name: 'datetime',
    canHandle: (prompt) => /今天几号|今天日期|现在几点|当前时间|星期几|今天星期/.test(prompt),
    run: getDateTimeAnswer
  },
  {
    name: 'calculator',
    canHandle: (prompt) => /计算|算一下|等于多少|[\d\s][+\-*/()%][\d\s]/.test(prompt) && extractMathExpression(prompt) !== null,
    run: getCalculationAnswer
  },
  {
    name: 'webpage',
    canHandle: (prompt) => extractUrl(prompt) !== null,
    run: readWebPage
  },
  {
    name: 'web-search',
    canHandle: (prompt) => /搜索|搜一下|查一下|网上查|联网查|最新|新闻|资料|是什么情况/.test(prompt),
    run: searchWeb
  }
];

export async function runAgentTool(prompt: string): Promise<ToolResult> {
  for (const tool of tools) {
    if (!tool.canHandle(prompt)) {
      continue;
    }

    return {
      handled: true,
      toolName: tool.name,
      answer: await runToolSafely(tool, prompt),
      synthesize: tool.name === 'web-search' || tool.name === 'webpage'
    };
  }

  return { handled: false };
}

async function runToolSafely(tool: AgentTool, prompt: string) {
  try {
    return await tool.run(prompt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `工具 ${tool.name} 执行失败：${message}`;
  }
}

async function getWeatherAnswer(prompt: string) {
  const locationQuery = extractLocation(prompt);
  const mcpAnswer = await tryWeatherMcp(prompt, locationQuery);
  if (mcpAnswer) {
    return mcpAnswer;
  }

  const location = knownLocations[locationQuery] ?? (await geocodeLocation(locationQuery));
  const weather = await fetchWeather(location.latitude, location.longitude, location.timezone);
  const current = weather.current;

  if (!current) {
    throw new Error('天气服务没有返回当前天气。');
  }

  const todayIndex = weather.daily?.time?.[0] ? 0 : -1;
  const maxTemp = todayIndex >= 0 ? weather.daily?.temperature_2m_max[todayIndex] : undefined;
  const minTemp = todayIndex >= 0 ? weather.daily?.temperature_2m_min[todayIndex] : undefined;
  const rainProbability = todayIndex >= 0 ? weather.daily?.precipitation_probability_max[todayIndex] : undefined;
  const dailyCode = todayIndex >= 0 ? weather.daily?.weather_code[todayIndex] : current.weather_code;
  const tempUnit = weather.current_units?.temperature_2m ?? '°C';
  const windUnit = weather.current_units?.wind_speed_10m ?? 'km/h';
  const tempRange =
    maxTemp === undefined || minTemp === undefined
      ? ''
      : `，今日气温约 ${Math.round(minTemp)}-${Math.round(maxTemp)}${tempUnit}`;
  const rainText = rainProbability === undefined ? '' : `，今日最高降雨概率 ${rainProbability}%`;

  return [
    `${location.name}今天${weatherCodeLabel(dailyCode)}。`,
    `当前气温 ${Math.round(current.temperature_2m)}${tempUnit}，体感 ${Math.round(current.apparent_temperature)}${tempUnit}，湿度 ${current.relative_humidity_2m}%${tempRange}${rainText}。`,
    `当前风速 ${Math.round(current.wind_speed_10m)} ${windUnit}。数据更新时间：${formatWeatherTime(current.time)}。`
  ].join('\n');
}

async function tryWeatherMcp(prompt: string, location: string) {
  const server = await getRuntimeMcpServerConfig('weather');
  if (!server) {
    return null;
  }

  try {
    const answer = await callRemoteMcpTool(server, server.toolName, {
      location,
      query: prompt,
      units: 'metric',
      language: 'zh-CN'
    });
    return answer ? `来自 ${server.name}：\n${answer}` : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `天气 MCP 调用失败，已切换到内置天气源。\n失败原因：${message}\n\n${await getFallbackWeatherAnswer(location)}`;
  }
}

async function getFallbackWeatherAnswer(locationQuery: string) {
  const location = knownLocations[locationQuery] ?? (await geocodeLocation(locationQuery));
  const weather = await fetchWeather(location.latitude, location.longitude, location.timezone);
  const current = weather.current;
  if (!current) {
    throw new Error('天气服务没有返回当前天气。');
  }
  const tempUnit = weather.current_units?.temperature_2m ?? '°C';
  return `${location.name}当前${weatherCodeLabel(current.weather_code)}，气温 ${Math.round(current.temperature_2m)}${tempUnit}，湿度 ${current.relative_humidity_2m}%，风速 ${Math.round(current.wind_speed_10m)} ${weather.current_units?.wind_speed_10m ?? 'km/h'}。`;
}

function getDateTimeAnswer() {
  return `当前时间：${new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'full',
    timeStyle: 'medium'
  }).format(new Date())}。`;
}

function getCalculationAnswer(prompt: string) {
  const expression = extractMathExpression(prompt);
  if (!expression) {
    throw new Error('没有识别到可计算的表达式。');
  }

  const result = Function(`"use strict"; return (${expression});`)() as unknown;
  if (typeof result !== 'number' || !Number.isFinite(result)) {
    throw new Error('计算结果不是有效数字。');
  }

  return `${expression} = ${Number.isInteger(result) ? result : Number(result.toFixed(8))}`;
}

async function readWebPage(prompt: string) {
  const urlText = extractUrl(prompt);
  if (!urlText) {
    throw new Error('没有识别到网址。');
  }

  const response = await fetch(urlText, { headers: { 'User-Agent': 'VoucherAI/0.1' } });
  if (!response.ok) {
    throw new Error(`网页读取失败：HTTP ${response.status}`);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (!contentType.includes('text/html')) {
    return `已读取 ${urlText}，内容类型：${contentType || 'unknown'}，前 1200 字：\n${text.slice(0, 1200)}`;
  }

  const title = extractTitle(text);
  const plainText = htmlToText(text).slice(0, 2400);
  return [`网页：${urlText}`, title ? `标题：${title}` : '', `正文摘录：\n${plainText}`].filter(Boolean).join('\n\n');
}

async function searchWeb(prompt: string) {
  const query = extractSearchQuery(prompt);
  const results = await searchDuckDuckGo(query);
  if (!results.length) {
    return `没有搜索到可用结果。查询词：${query}`;
  }

  return [
    `联网搜索结果：${query}`,
    ...results.slice(0, 6).map((result, index) =>
      [`${index + 1}. ${result.title}`, result.snippet ? `摘要：${result.snippet}` : '', `链接：${result.url}`]
        .filter(Boolean)
        .join('\n')
    )
  ].join('\n\n');
}

async function geocodeLocation(query: string) {
  const candidates = buildLocationCandidates(query);

  for (const candidate of candidates) {
    const result = await geocodeWithOpenMeteo(candidate).catch(() => null);
    if (result) {
      return result;
    }
  }

  for (const candidate of candidates) {
    const result = await geocodeWithNominatim(candidate).catch(() => null);
    if (result) {
      return result;
    }
  }

  throw new Error(`没有找到城市：${query}`);
}

function buildLocationCandidates(query: string) {
  const trimmed = query.trim();
  const withoutSuffix = trimmed.replace(/[市县区]$/, '');
  const candidates = [
    trimmed,
    withoutSuffix,
    `${withoutSuffix}市`,
    `${withoutSuffix}, 中国`,
    `${withoutSuffix}市, 中国`,
    pinyinAliases[trimmed],
    pinyinAliases[withoutSuffix],
    pinyinAliases[trimmed] ? `${pinyinAliases[trimmed]}, China` : '',
    pinyinAliases[withoutSuffix] ? `${pinyinAliases[withoutSuffix]}, China` : ''
  ].filter(Boolean) as string[];

  return Array.from(new Set(candidates));
}

async function geocodeWithOpenMeteo(query: string) {
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.searchParams.set('name', query);
  url.searchParams.set('count', '1');
  url.searchParams.set('language', 'zh');
  url.searchParams.set('format', 'json');

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`地理编码失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as GeoResult;
  const result = data.results?.[0];
  if (!result) {
    return null;
  }

  return {
    name: [result.admin1, result.name].filter(Boolean).join(' '),
    latitude: result.latitude,
    longitude: result.longitude,
    timezone: result.timezone ?? 'auto'
  };
}

async function geocodeWithNominatim(query: string) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  url.searchParams.set('accept-language', 'zh-CN,zh,en');

  const response = await fetch(url, {
    headers: { 'User-Agent': 'VoucherAI/0.1 geocoder' }
  });
  if (!response.ok) {
    throw new Error(`Nominatim 地理编码失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as NominatimResult;
  const result = data[0];
  if (!result) {
    return null;
  }

  return {
    name: result.display_name.split(',').slice(0, 2).join(','),
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    timezone: 'auto'
  };
}

async function fetchWeather(latitude: number, longitude: number, timezone: string) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(latitude));
  url.searchParams.set('longitude', String(longitude));
  url.searchParams.set('timezone', timezone);
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m'
  );
  url.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
  );
  url.searchParams.set('forecast_days', '1');

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`天气查询失败：HTTP ${response.status}`);
  }

  return (await response.json()) as WeatherResult;
}

async function searchDuckDuckGo(query: string) {
  const instantResults = await searchDuckDuckGoInstant(query).catch(() => []);
  if (instantResults.length) {
    return instantResults;
  }
  return searchBingHtml(query);
}

async function searchDuckDuckGoInstant(query: string) {
  const url = new URL('https://api.duckduckgo.com/');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('no_redirect', '1');
  url.searchParams.set('no_html', '1');
  url.searchParams.set('kl', 'cn-zh');

  const response = await fetch(url, { headers: { 'User-Agent': 'VoucherAI/0.1' } });
  if (!response.ok) {
    throw new Error(`搜索失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    AbstractText?: string;
    AbstractURL?: string;
    Heading?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
      Topics?: Array<{ Text?: string; FirstURL?: string }>;
    }>;
  };

  const results: Array<{ title: string; snippet: string; url: string }> = [];
  if (data.AbstractText && data.AbstractURL) {
    results.push({ title: data.Heading || query, snippet: data.AbstractText, url: data.AbstractURL });
  }
  for (const topic of data.RelatedTopics ?? []) {
    if (topic.Text && topic.FirstURL) {
      results.push(splitDuckTopic(topic.Text, topic.FirstURL));
    }
    for (const nested of topic.Topics ?? []) {
      if (nested.Text && nested.FirstURL) {
        results.push(splitDuckTopic(nested.Text, nested.FirstURL));
      }
    }
  }

  return dedupeResults(results);
}

async function searchBingHtml(query: string) {
  const url = new URL('https://www.bing.com/search');
  url.searchParams.set('q', query);
  url.searchParams.set('setlang', 'zh-CN');
  url.searchParams.set('cc', 'CN');

  const response = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'
    }
  });
  if (!response.ok) {
    throw new Error(`搜索失败：HTTP ${response.status}`);
  }

  const html = await response.text();
  const results: Array<{ title: string; snippet: string; url: string }> = [];
  const items = html.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) ?? [];
  for (const item of items) {
    const linkMatch = item.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch?.[1] || !linkMatch?.[2]) {
      continue;
    }
    const snippet =
      item.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ??
      item.match(/<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ??
      '';
    results.push({
      title: htmlToText(linkMatch[2]).slice(0, 120),
      snippet: htmlToText(snippet).slice(0, 260),
      url: decodeHtml(linkMatch[1])
    });
  }

  return dedupeResults(results);
}

function extractLocation(prompt: string) {
  for (const location of Object.keys(knownLocations)) {
    if (prompt.includes(location)) {
      return location;
    }
  }

  const patterns = [
    /(?:今天|明天|后天)?([\u4e00-\u9fa5·]{2,12})(?:的)?天气/,
    /([\u4e00-\u9fa5·]{2,12})(?:天气|气温|温度|下雨|降雨)/,
    /weather\s+(?:in\s+)?([a-zA-Z\s.'-]{2,60})/i
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return '广州';
}

function extractMathExpression(prompt: string) {
  const normalized = prompt
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',');
  const match = normalized.match(/[-+*/().%\d\s]{3,}/);
  const expression = match?.[0]?.trim();
  if (!expression || !/^[\d+\-*/().%\s]+$/.test(expression)) {
    return null;
  }
  return expression;
}

function extractUrl(prompt: string) {
  const match = prompt.match(/https?:\/\/[^\s，。？！]+/i);
  return match?.[0] ?? null;
}

function extractSearchQuery(prompt: string) {
  return prompt
    .replace(/请?帮?我?(搜索|搜一下|查一下|查一查|网上查|联网查|检索|找一下)/g, '')
    .replace(/最新的?/g, '最新')
    .trim()
    .slice(0, 120);
}

function splitDuckTopic(text: string, url: string) {
  const [title, ...rest] = text.split(' - ');
  return { title: title || text.slice(0, 40), snippet: rest.join(' - ') || text, url };
}

function dedupeResults(results: Array<{ title: string; snippet: string; url: string }>) {
  const seen = new Set<string>();
  return results.filter((result) => {
    if (seen.has(result.url)) {
      return false;
    }
    seen.add(result.url);
    return true;
  });
}

function extractTitle(html: string) {
  return decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '');
}

function htmlToText(html: string) {
  return decodeHtml(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function decodeHtml(value: string) {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function weatherCodeLabel(code: number | undefined) {
  if (code === undefined) {
    return '天气情况暂不明确';
  }
  if (code === 0) {
    return '晴';
  }
  if ([1, 2, 3].includes(code)) {
    return '多云';
  }
  if ([45, 48].includes(code)) {
    return '有雾';
  }
  if ([51, 53, 55, 56, 57].includes(code)) {
    return '有毛毛雨';
  }
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    return '有雨';
  }
  if ([71, 73, 75, 77, 85, 86].includes(code)) {
    return '有雪';
  }
  if ([95, 96, 99].includes(code)) {
    return '有雷雨';
  }
  return '天气有变化';
}

function formatWeatherTime(value: string) {
  return value.replace('T', ' ');
}
