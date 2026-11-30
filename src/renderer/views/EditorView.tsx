import { EditorTopBar } from '../components/EditorTopBar'
import { PhotoDetailPanel } from '../components/PhotoDetailPanel'
import { PhotoImportPanel } from '../components/PhotoImportPanel'
import { PhotoList } from '../components/PhotoList'
import { PreviewPanel } from '../components/PreviewPanel'
import { ProjectInfoPanel } from '../components/ProjectInfoPanel'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import styles from './EditorView.module.css'

/**
 * 编辑器三区（需求文档 FR-EDIT-01）：
 * 左「素材区」放照片与导入，中「工作区」排版当前页，右「信息区」按选择切换内容。
 *
 * 信息区规则：选中素材照片时只显示照片详情；其余时候显示项目信息与页面设置。
 * 点击工作区会清掉素材选中（`PreviewPanel` 负责），于是编辑版面时右侧始终是项目信息。
 */
export function EditorView() {
  const document = useProjectSession((state) => state.session?.document)
  const selectedPhotoId = useEditorUi((state) => state.selectedPhotoId)
  const selectedPhoto = document?.photos.find((photo) => photo.id === selectedPhotoId)

  return (
    <div className={styles.shell}>
      <div className={styles.top}>
        <EditorTopBar />
      </div>

      <aside className={styles.rail}>
        <PhotoList />
        <PhotoImportPanel />
      </aside>

      <main className={styles.preview}>
        <PreviewPanel />
      </main>

      <aside className={styles.side}>
        {selectedPhoto !== undefined ? (
          <section className={styles.panel} data-smoke="side-photo">
            <PhotoDetailPanel photo={selectedPhoto} />
          </section>
        ) : (
          <section className={styles.panel} data-smoke="side-project">
            <ProjectInfoPanel />
          </section>
        )}
      </aside>
    </div>
  )
}
