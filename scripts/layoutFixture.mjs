import { randomUUID } from 'node:crypto'

/**
 * 自由版面的人工夹具（开发期工具）：只产文档数据，渲染走的仍是应用自己的 `shared/magazine`。
 *
 * v2 起没有模板与槽位，页面就是一组按显示区 mm 定位的元素；这里按照片比例给每页排一张图，
 * 并在图下方放一条描述，覆盖不同宽度、横竖比例与粗斜体文字。
 */

/** 样本形状：横、竖、方、超长竖、横幅五种比例，覆盖实际导入会遇到的方向 */
export const SAMPLE_SHAPES = [
  { file: '峡湾-0612.jpg', width: 1800, height: 806, hue: 208 },
  { file: '灯塔 02.jpg', width: 700, height: 1650, hue: 32 },
  { file: '50%麦田.jpg', width: 1600, height: 1000, hue: 84 },
  { file: '街角-下午.jpg', width: 1200, height: 1200, hue: 0 },
  { file: '梯子.jpg', width: 640, height: 1500, hue: 268 },
  { file: '港口吊臂.jpg', width: 1500, height: 938, hue: 190 },
  { file: '胡杨-倒而不烂.jpg', width: 460, height: 1090, hue: 46 },
  { file: '雪线以上.jpg', width: 1700, height: 1063, hue: 220 }
]

/** 描述文本：中英混排、软换行、粗体与斜体、右对齐段，以及一批必须进子集的字 */
const DESCRIPTIONS = [
  [
    { runs: [{ text: '清早的雾从水面浮起来，' }, { text: '船还没动', bold: true }, { text: '，只有桨把光打碎。' }] },
    { runs: [{ text: 'Fog over the inlet, 06:12.', italic: true }] }
  ],
  [
    {
      runs: [
        { text: '台阶是后来砌的，塔身一直是原来那块石头。' },
        { text: '我在这儿站了很久，久到影子从西边转到了东边。', breakBefore: true },
        { text: '有些东西不需要被解释，它站在那里就够了。' }
      ]
    },
    { align: 'right', runs: [{ text: '——记于第四日' }] }
  ],
  [{ runs: [{ text: '麦茬还留着，风把云推着走。远处那排树是去年秋天栽的，现在比人高了。' }] }],
  [
    { runs: [{ text: '路口有一家不挂牌的铺子，老板只在下午三点开门。' }] },
    { runs: [{ text: '他说话很慢，做事也慢，但每一样都齐整。', breakBefore: true }] }
  ],
  [{ runs: [{ text: '梯子靠在墙上，没人承认是自己搬来的。' }] }],
  [
    {
      runs: [
        { text: '港口的吊臂停在半空，' },
        { text: '像一句没说完的话', italic: true },
        { text: '。集装箱上有盐渍，摸上去粗粗的。' }
      ]
    }
  ]
]

/** 照片项：`fileName` 保留用户给的写法（含中文、空格与 `%`），派生文件一律按 id 命名 */
export function fixturePhoto(index, takenAt) {
  const shape = SAMPLE_SHAPES[index % SAMPLE_SHAPES.length]
  return {
    id: randomUUID(),
    fileName: shape.file,
    sourcePath: null,
    bytes: 0,
    hash: '0'.repeat(64),
    takenAt,
    camera: '夹具样本',
    displayWidth: shape.width,
    displayHeight: shape.height,
    encodedWidth: shape.width,
    encodedHeight: shape.height,
    orientation: 1,
    aspect: shape.width / shape.height,
    description: sampleDescription(index)
  }
}

/** 按序号取一段夹具描述：冒烟只需要给导入进来的照片补上描述，不需要重造照片项 */
export function sampleDescription(index) {
  return { blocks: DESCRIPTIONS[index % DESCRIPTIONS.length] }
}

const DISPLAY_W = 180
const DISPLAY_H = 267
const WIDTHS = [80, 126, 166, 180, 90, 120]

/**
 * 六页人工版面：每页一张照片 + 图下描述，宽度覆盖 80/90/120/126/166/180mm。
 * 照片高度按自身比例派生，放不下时整体缩小，保证元素都落在显示区内。
 */
export function fixturePages(photos) {
  const at = (order) => photos[order % photos.length]
  return WIDTHS.map((requested, index) => {
    const photo = at(index)
    let width = requested
    let height = width / photo.aspect
    if (height > 200) {
      height = 200
      width = height * photo.aspect
    }
    const x = Math.max(0, (DISPLAY_W - width) / 2)
    const y = 18 + (index % 3) * 8
    const descriptionY = Math.min(DISPLAY_H - 20, y + height + 4)
    return {
      id: randomUUID(),
      elements: [
        {
          id: randomUUID(),
          kind: 'photo',
          photoId: photo.id,
          rect: { x: round(x), y: round(y), w: round(width), h: round(height) }
        },
        {
          id: randomUUID(),
          kind: 'description',
          photoId: photo.id,
          rect: { x: round(x), y: round(descriptionY), w: round(width) },
          fontFamily: 'PZ Serif',
          fontSizePt: 9
        }
      ]
    }
  })
}

function round(value) {
  return Math.round(value * 10) / 10
}
