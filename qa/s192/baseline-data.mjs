import { createHash } from 'node:crypto';
import * as model from '../../.test-build/model.js';

export function createCanonicalDataFingerprint(data) {
  if (!data) return { hash: 'null', summary: 'null' };

  // Sort spaces by ID
  const spaces = (data.spaces || []).map(s => ({
    id: s.id,
    name: s.name,
    icon: s.icon,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Sort folders by ID
  const folders = (data.folders || []).map(f => ({
    id: f.id,
    spaceId: f.spaceId,
    name: f.name,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Sort groups by ID
  const groups = (data.groups || []).map(g => ({
    id: g.id,
    spaceId: g.spaceId,
    folderId: g.folderId,
    name: g.name,
    order: g.order ?? 0,
    collapsed: !!g.collapsed,
    view: g.view ?? 'inherit',
    updatedAt: g.updatedAt ?? 0,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Sort bookmarks by ID
  const bookmarks = (data.bookmarks || []).map(b => ({
    id: b.id,
    spaceId: b.spaceId,
    folderId: b.folderId,
    groupId: b.groupId,
    name: b.name,
    tagId: b.tagId || null,
    internalUrl: b.internalUrl || null,
    externalUrl: b.externalUrl || null,
    order: b.order ?? 0,
    updatedAt: b.updatedAt ?? 0,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Sort tags by ID
  const tags = (data.tags || []).map(t => ({
    id: t.id,
    spaceId: t.spaceId,
    name: t.name,
    color: t.color,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Sort tombstones by ID
  const tombstones = (data.tombstones || []).map(t => ({
    id: t.id,
    deletedAt: t.deletedAt,
  })).sort((a, b) => a.id.localeCompare(b.id));

  // Synced preferences
  const prefs = data.preferences ? {
    globalView: data.preferences.globalView,
    network: data.preferences.network,
    theme: data.preferences.theme,
    panelOpacity: data.preferences.panelOpacity,
    glassBlur: data.preferences.glassBlur,
    wallpaper: data.preferences.wallpaper ? {
      enabled: !!data.preferences.wallpaper.enabled,
      mode: data.preferences.wallpaper.mode,
      assetId: data.preferences.wallpaper.asset?.id || null,
      assetHash: data.preferences.wallpaper.asset?.hash || null,
    } : null,
  } : null;

  const canonicalObj = {
    version: data.version ?? 2,
    spaces,
    folders,
    groups,
    bookmarks,
    tags,
    tombstones,
    preferences: prefs,
  };

  const canonicalJson = JSON.stringify(canonicalObj);
  const hash = createHash('sha256').update(canonicalJson).digest('hex');

  return {
    hash,
    summary: {
      spacesCount: spaces.length,
      foldersCount: folders.length,
      groupsCount: groups.length,
      bookmarksCount: bookmarks.length,
      tagsCount: tags.length,
      tombstonesCount: tombstones.length,
      theme: prefs?.theme,
      panelOpacity: prefs?.panelOpacity,
      glassBlur: prefs?.glassBlur,
      wallpaperAssetId: prefs?.wallpaper?.assetId,
    },
    canonicalObj,
  };
}

export function createS192BaselineDataset(serverUrl = 'http://127.0.0.1:0/SpaceNav/', username = 'test-user') {
  const baseTimestamp = 1730000000000;
  const destination = `${serverUrl.endsWith('/') ? serverUrl : serverUrl + '/'}|${encodeURIComponent(username)}`;

  // 1. 3 Spaces: work, personal, custom
  const spaces = [
    { id: 'work', name: '工作空间', icon: 'briefcase', order: 0 },
    { id: 'personal', name: '个人空间', icon: 'home', order: 1 },
    { id: 'custom', name: '项目研发', icon: 'code', order: 2 },
  ];

  // 2. 6 Folders: 2 per space
  const folders = [
    { id: 'f-work-prod', spaceId: 'work', name: '生产运管' },
    { id: 'f-work-monitor', spaceId: 'work', name: '监控告警' },
    { id: 'f-pers-life', spaceId: 'personal', name: '生活娱乐' },
    { id: 'f-pers-finance', spaceId: 'personal', name: '财务管理' },
    { id: 'f-cust-edge', spaceId: 'custom', name: '边缘计算' },
    { id: 'f-cust-arch', spaceId: 'custom', name: '架构设计' },
  ];

  // 3. 10 Groups across folders
  const groups = [
    { id: 'g-1', spaceId: 'work', folderId: 'f-work-prod', name: '核心平台与网关', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-2', spaceId: 'work', folderId: 'f-work-prod', name: '边检与专项系统', order: 1, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-3', spaceId: 'work', folderId: 'f-work-monitor', name: '集群监控指标', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-4', spaceId: 'work', folderId: 'f-work-monitor', name: '日志与链路追踪', order: 1, collapsed: true, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp }, // collapsed group
    { id: 'g-5', spaceId: 'personal', folderId: 'f-pers-life', name: '资讯与阅读', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-6', spaceId: 'personal', folderId: 'f-pers-life', name: '音视频与流媒体', order: 1, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-7', spaceId: 'personal', folderId: 'f-pers-finance', name: '理财与资产统计', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-8', spaceId: 'custom', folderId: 'f-cust-edge', name: '边缘节点管理', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-9', spaceId: 'custom', folderId: 'f-cust-edge', name: '物联消息总线', order: 1, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'g-10', spaceId: 'custom', folderId: 'f-cust-arch', name: '架构蓝图与规范', order: 0, collapsed: false, view: 'inherit', createdAt: baseTimestamp, updatedAt: baseTimestamp },
  ];

  // 4. Tags
  const tags = [
    { id: 'tag-core', spaceId: 'work', name: '核心', color: 'red', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'tag-warn', spaceId: 'work', name: '告警', color: 'amber', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'tag-daily', spaceId: 'personal', name: '日常', color: 'green', createdAt: baseTimestamp, updatedAt: baseTimestamp },
    { id: 'tag-edge', spaceId: 'custom', name: '边缘', color: 'blue', createdAt: baseTimestamp, updatedAt: baseTimestamp },
  ];

  // 5. 100 Bookmarks
  // Must include:
  // - 楚雄平台
  // - 珠海边检项目
  // - 成都 EMQX
  // - 新疆阿克苏 K8S
  const bookmarks = [];

  // Key required bookmarks:
  bookmarks.push({
    id: 'bm-chuxiong',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '楚雄平台',
    icon: 'auto',
    color: 'blue',
    tagId: 'tag-core',
    internalUrl: 'http://10.128.8.20/chuxiong/console',
    externalUrl: 'https://chuxiong.synthetic.test/console',
    order: 0,
    createdAt: baseTimestamp + 10,
    updatedAt: baseTimestamp + 10,
  });

  bookmarks.push({
    id: 'bm-zhuhai',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-2',
    name: '珠海边检项目',
    icon: 'auto',
    color: 'green',
    tagId: 'tag-core',
    internalUrl: 'http://10.128.9.15/zhuhai-border/portal',
    externalUrl: 'https://zhuhai.synthetic.test/border-check',
    order: 1,
    createdAt: baseTimestamp + 20,
    updatedAt: baseTimestamp + 20,
  });

  bookmarks.push({
    id: 'bm-emqx-chengdu',
    spaceId: 'custom',
    folderId: 'f-cust-edge',
    groupId: 'g-9',
    name: '成都 EMQX',
    icon: 'auto',
    color: 'purple',
    tagId: 'tag-edge',
    internalUrl: 'http://10.200.1.50:18083',
    externalUrl: 'https://emqx-chengdu.synthetic.test/cluster',
    order: 0,
    createdAt: baseTimestamp + 30,
    updatedAt: baseTimestamp + 30,
  });

  bookmarks.push({
    id: 'bm-aksu-k8s',
    spaceId: 'work',
    folderId: 'f-work-monitor',
    groupId: 'g-3',
    name: '新疆阿克苏 K8S',
    icon: 'auto',
    color: 'amber',
    tagId: 'tag-warn',
    internalUrl: 'http://10.88.4.10:6443',
    externalUrl: 'https://aksu-k8s.synthetic.test/k8s',
    order: 0,
    createdAt: baseTimestamp + 40,
    updatedAt: baseTimestamp + 40,
  });

  // Additional 96 bookmarks covering groups, folders, search, chinese and pinyin names
  const cities = ['北京', '上海', '广州', '深圳', '杭州', '南京', '武汉', '西安', '昆明', '贵阳', '拉萨', '乌鲁木齐', '哈尔滨', '沈阳', '大连', '青岛'];
  const modules = ['配置中心', '服务网关', '日志追踪', '指标大屏', '链路诊断', '计费审计', '容灾控制台', '消息中继', 'API开放平台', 'CI/CD发布', '安全态势感知', '弹性伸缩'];

  let count = 4;
  for (let i = 0; i < 96; i++) {
    const group = groups[i % groups.length];
    const cityName = cities[i % cities.length];
    const modName = modules[i % modules.length];
    const bmId = `bm-auto-${String(i + 1).padStart(3, '0')}`;
    const name = `${cityName} ${modName} 节点-${(i % 5) + 1}`;
    const hasTag = (i % 3 === 0);
    const tagId = hasTag ? (group.spaceId === 'work' ? 'tag-core' : group.spaceId === 'personal' ? 'tag-daily' : 'tag-edge') : null;

    bookmarks.push({
      id: bmId,
      spaceId: group.spaceId,
      folderId: group.folderId,
      groupId: group.id,
      name,
      icon: 'auto',
      color: i % 2 === 0 ? 'blue' : 'cyan',
      tagId: tagId,
      internalUrl: `http://10.${(i % 250) + 1}.1.${(i % 200) + 2}:8080/node`,
      externalUrl: `https://node-${i + 1}.${group.spaceId}.synthetic.test`,
      order: Math.floor(i / groups.length),
      createdAt: baseTimestamp + 100 + i * 10,
      updatedAt: baseTimestamp + 100 + i * 10,
    });
    count++;
  }

  // 6. Tombstones (2 items deleted within 90 days)
  const now = Date.now();
  const tombstones = [
    { id: 'bm-old-deleted-1', type: 'bookmark', deletedAt: now - 86400 * 1000 * 5 }, // deleted 5 days ago
    { id: 'f-old-deleted-1', type: 'folder', deletedAt: now - 86400 * 1000 * 12 }, // deleted 12 days ago
  ];

  // 7. Synthetic wallpaper asset & settings conforming to WallpaperRef specification
  const dummyWallpaperBytes = Buffer.from('FAKE-JPEG-WALLPAPER-SYNTHETIC-DATA-S192');
  const wallpaperHash = createHash('sha256').update(dummyWallpaperBytes).digest('hex'); // 64-char hex
  const wallpaperAsset = {
    id: wallpaperHash,
    version: wallpaperHash,
    file: `assets/wallpapers/wallpaper-${wallpaperHash}.jpg`,
    mime: 'image/jpeg',
  };

  const preferences = {
    globalView: 'grid',
    globalListColumns: 'auto',
    globalListDensity: 'compact',
    globalShowUrl: false,
    displayUpdatedAt: baseTimestamp,
    network: 'internal',
    theme: 'ocean-glass',
    themeUpdatedAt: baseTimestamp,
    panelOpacity: 0.85,
    panelOpacityUpdatedAt: baseTimestamp,
    glassBlur: 12,
    glassBlurUpdatedAt: baseTimestamp,
    spaceId: 'work',
    selectedFolders: {
      work: 'f-work-prod',
      personal: 'f-pers-life',
      custom: 'f-cust-edge',
    },
    folderViews: {},
    ungroupedCollapsed: {},
    wallpaper: {
      enabled: true,
      fit: 'cover',
      positionX: 50,
      positionY: 50,
      brightness: 0.75,
      blur: 0,
      overlay: 0.3,
      asset: wallpaperAsset,
      updatedAt: baseTimestamp,
    },
    wallpaperDestination: destination,
    wallpaperPublished: {
      enabled: true,
      fit: 'cover',
      positionX: 50,
      positionY: 50,
      brightness: 0.75,
      blur: 0,
      overlay: 0.3,
      asset: wallpaperAsset,
      updatedAt: baseTimestamp,
    },
    updatedAt: baseTimestamp,
  };

  const navData = model.migrateData({
    version: 2,
    spaces,
    folders,
    groups,
    bookmarks,
    tags,
    tombstones,
    preferences,
  });

  return {
    navData,
    wallpaperAsset,
    dummyWallpaperBytes,
    fingerprint: createCanonicalDataFingerprint(navData),
  };
}
