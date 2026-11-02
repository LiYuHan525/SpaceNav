const TAG_COLORS = [
  { id: 'blue', name: '蓝色' },
  { id: 'cyan', name: '青绿' },
  { id: 'green', name: '绿色' },
  { id: 'purple', name: '紫色' },
  { id: 'orange', name: '橙色' },
  { id: 'red', name: '红色' },
  { id: 'amber', name: '黄色' },
  { id: 'gray', name: '灰色' },
];

const CHINESE_PREFIXES = [
  '中国移动', '咪咕文化', '终端公司', '政企事业部', '中移金科',
  '信安中心', '物联网基地', '南方基地', '北京边检', '珠海边检',
  '新疆阿克苏', '成都创新院', '重庆分公司', '长沙研发中心', '厦门大数据'
];

const CHINESE_SYSTEMS = [
  '集中运管平台', '监控看板', '数据中台', '微服务网关', '日志检索系统',
  '容灾切换控制台', '告警中心', '权限审计平台', '统一配置中心', 'CI/CD流水线',
  '服务治理控制台', '消息总线集群', '知识图谱', '安全合规扫描', '计费清算系统'
];

const ENGLISH_SYSTEMS = [
  'Grafana Metrics Dashboard', 'Prometheus AlertManager', 'ArgoCD Multi-Cluster',
  'GitHub Enterprise Server', 'Kibana Log Viewer', 'Vault Secret Engine',
  'Kong API Gateway Admin', 'Jaeger Distributed Tracing', 'Harbor Registry Portal',
  'Elasticsearch Cluster Ops', 'Kafka Connect UI', 'RabbitMQ Management Node',
  'MinIO Object Storage Console', 'SonarQube Code Quality', 'OpenTelemetry Collector'
];

const NUMERIC_SUFFIXES = [
  'Node-01 (10.128.4.10)', 'Cluster-B (Port 8443)', 'Pod-7c9b8f4-2x',
  'Zone-A (v2.14.0)', '2026-Q4-Preview', 'DC-02 Rack-14', 'VLAN-4096'
];

const LONG_NAMES = [
  '中国移动通信集团信息技术中心全国一级业务运营支撑与多活容灾管理系统调度门户',
  '集中化端到端全业务全链路智能故障自愈与网络拓扑自动重构决策分析平台 (2026旗舰版)',
  '面向跨省跨域异构多云环境的下一代微服务实时鉴权与双向传输数据安全网关管理系统'
];

export function generateSyntheticDataset(totalBookmarks = 1000) {
  // 10 Spaces
  const spaceIcons = ['work', 'star', 'home', 'folder', 'tag', 'code', 'cloud', 'lock', 'tool', 'setting'];
  const spaces = Array.from({ length: 10 }, (_, i) => ({
    id: `space-${i}`,
    name: i === 0 ? '工作空间 (主)' : `业务域-${i + 1}`,
    icon: spaceIcons[i % spaceIcons.length],
    order: i,
    createdAt: 1730000000000 + i * 1000,
    updatedAt: 1730000000000 + i * 1000,
  }));

  // Tags (3 per space)
  const tags = [];
  spaces.forEach((sp, sIdx) => {
    for (let t = 0; t < 3; t++) {
      const color = TAG_COLORS[(sIdx * 3 + t) % TAG_COLORS.length].id;
      tags.push({
        id: `tag-${sp.id}-${t}`,
        spaceId: sp.id,
        name: `${sp.name} 标签-${t + 1}`,
        color,
        createdAt: 1730000000000 + t * 500,
        updatedAt: 1730000000000 + t * 500,
      });
    }
  });

  // Folders (4 folders per space = 40 folders)
  const folders = [];
  spaces.forEach((sp) => {
    for (let f = 0; f < 4; f++) {
      folders.push({
        id: `folder-${sp.id}-${f}`,
        spaceId: sp.id,
        name: f === 0 ? '核心生产系统' : f === 1 ? '测试验证环境' : f === 2 ? '运维巡检工具' : '文档与规范',
      });
    }
  });

  // Groups (3 groups per folder + 1 ungrouped slot)
  const groups = [];
  folders.forEach((fd) => {
    for (let g = 0; g < 3; g++) {
      groups.push({
        id: `group-${fd.id}-${g}`,
        spaceId: fd.spaceId,
        folderId: fd.id,
        name: g === 0 ? '核心集群与网关' : g === 1 ? '业务应用及面板' : '辅助中间件',
        order: g,
        collapsed: false,
        view: 'inherit',
        createdAt: 1730000000000,
        updatedAt: 1730000000000,
      });
    }
  });

  // Bookmarks distribution
  // To fulfill "单 Folder 中大量书签", folder-space-0-0 will get 30% of total bookmarks if total >= 500
  const heavyFolderId = 'folder-space-0-0';
  const heavyCount = totalBookmarks >= 500 ? Math.floor(totalBookmarks * 0.3) : Math.floor(totalBookmarks / 4);
  const remainingCount = totalBookmarks - heavyCount;

  const bookmarks = [];
  let bmIdx = 0;

  function createBookmark(spId, fId, gId) {
    const id = `bm-${bmIdx++}`;
    const pattern = bmIdx % 6;
    let name = '';
    if (pattern === 0) {
      name = `${CHINESE_PREFIXES[bmIdx % CHINESE_PREFIXES.length]} ${CHINESE_SYSTEMS[bmIdx % CHINESE_SYSTEMS.length]}`;
    } else if (pattern === 1) {
      name = `${ENGLISH_SYSTEMS[bmIdx % ENGLISH_SYSTEMS.length]} [${NUMERIC_SUFFIXES[bmIdx % NUMERIC_SUFFIXES.length]}]`;
    } else if (pattern === 2) {
      name = `${CHINESE_PREFIXES[bmIdx % CHINESE_PREFIXES.length]} ${ENGLISH_SYSTEMS[bmIdx % ENGLISH_SYSTEMS.length]}`;
    } else if (pattern === 3) {
      name = `${CHINESE_SYSTEMS[bmIdx % CHINESE_SYSTEMS.length]} (专线 ${bmIdx % 100})`;
    } else if (pattern === 4 && bmIdx % 20 === 0) {
      name = LONG_NAMES[bmIdx % LONG_NAMES.length];
    } else {
      name = `${CHINESE_PREFIXES[bmIdx % CHINESE_PREFIXES.length]} ${NUMERIC_SUFFIXES[bmIdx % NUMERIC_SUFFIXES.length]}`;
    }

    const spaceTags = tags.filter(t => t.spaceId === spId);
    const tagId = bmIdx % 3 === 0 && spaceTags.length ? spaceTags[bmIdx % spaceTags.length].id : null;
    const colors = ['blue', 'cyan', 'green', 'purple', 'orange', 'red', 'amber', 'gray'];

    return {
      id,
      spaceId: spId,
      folderId: fId,
      groupId: gId,
      name,
      tagId,
      color: colors[bmIdx % colors.length],
      icon: 'auto',
      internalUrl: `https://intranet-${bmIdx}.internal.cmii.chinamobile.com:8443/console`,
      externalUrl: `https://service-${bmIdx}.example.com/app`,
      order: bmIdx,
      createdAt: 1730000000000 + bmIdx * 10,
      updatedAt: 1730000000000 + bmIdx * 10,
    };
  }

  // 1. Generate heavy folder bookmarks
  const heavyGroups = groups.filter(g => g.folderId === heavyFolderId);
  for (let i = 0; i < heavyCount; i++) {
    const gId = i % 4 === 0 ? null : heavyGroups[i % heavyGroups.length].id;
    bookmarks.push(createBookmark('space-0', heavyFolderId, gId));
  }

  // 2. Generate remaining bookmarks distributed across all other folders
  const otherFolders = folders.filter(f => f.id !== heavyFolderId);
  for (let i = 0; i < remainingCount; i++) {
    const fd = otherFolders[i % otherFolders.length];
    const fdGroups = groups.filter(g => g.folderId === fd.id);
    const gId = i % 4 === 0 ? null : (fdGroups.length ? fdGroups[i % fdGroups.length].id : null);
    bookmarks.push(createBookmark(fd.spaceId, fd.id, gId));
  }

  const selectedFolders = {};
  spaces.forEach(sp => {
    selectedFolders[sp.id] = `folder-${sp.id}-0`;
  });

  const navData = {
    version: 2,
    spaces,
    folders,
    groups,
    bookmarks,
    tags,
    preferences: {
      spaceId: 'space-0',
      selectedFolders,
      network: 'external',
      theme: 'ocean-glass',
      panelOpacity: 50,
      glassBlur: 8,
      searchEngine: 'google',
      globalView: 'grid',
      globalListColumns: 'auto',
      globalListDensity: 'compact',
      globalShowUrl: false,
      folderViews: {},
      ungroupedCollapsed: {},
    },
    tombstones: [],
  };

  return navData;
}
