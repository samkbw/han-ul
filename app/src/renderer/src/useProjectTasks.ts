import { useEffect, useRef, useState } from 'react'
import type { ProjectTask, ProjectTaskTerminal } from '@shared/ipc-types'
import { api, errText } from './api'
import type { TaskMode, TaskSelection } from './components/ProjectTaskPicker'
import { forgetTerminal, watchTerminals } from './terminalBus'

export function useProjectTasks(projectId: string | undefined, showTerminal: () => void, onError: (message: string) => void) {
  const [selection, setSelection] = useState<TaskSelection>()
  const [launched, setLaunched] = useState<ProjectTaskTerminal>()
  const currentProject = useRef(projectId)
  currentProject.current = projectId
  const pending = useRef(false)

  useEffect(() => {
    if (!launched || launched.projectId === projectId) return
    setLaunched(undefined)
    if (!launched.reused) void api.invoke('projectTasks.stop', launched.terminalId)
      .catch(error => onError(errText(error))).finally(() => forgetTerminal(launched.terminalId))
  }, [launched, projectId, onError])

  const run = async (id: string, task: ProjectTask, setBuild = false) => {
    watchTerminals()
    const terminal = await api.invoke('projectTasks.run', id, task, setBuild)
    if (currentProject.current !== id) {
      if (!terminal.reused) await api.invoke('projectTasks.stop', terminal.terminalId).finally(() => forgetTerminal(terminal.terminalId))
      return
    }
    setLaunched(terminal)
    showTerminal()
  }

  const open = async (mode: TaskMode) => {
    if (!projectId || pending.current) return
    pending.current = true
    try {
      const { tasks, defaultBuild } = await api.invoke('projectTasks.list', projectId)
      if (currentProject.current !== projectId) return
      if (mode === 'build' && defaultBuild) { await run(projectId, defaultBuild); return }
      const matches = mode === 'build' ? tasks.filter(task => /^build(?::|$)/.test(task.script))
        : mode === 'rebuild' ? tasks.filter(task => /^rebuild(?::|$)/.test(task.script) && (!defaultBuild || task.manifest === defaultBuild.manifest))
        : mode === 'test' ? tasks.filter(task => /^test(?::|$)/.test(task.script)) : tasks
      if ((mode === 'build' || mode === 'rebuild') && matches.length === 1) { await run(projectId, matches[0]); return }
      setSelection({ projectId, mode, tasks: mode === 'build' && !matches.length ? tasks : matches })
    } catch (error) { if (currentProject.current === projectId) onError(errText(error)) }
    finally { pending.current = false }
  }

  const choose = async (task: ProjectTask) => {
    if (!selection || selection.projectId !== currentProject.current || pending.current) return
    setSelection(undefined)
    pending.current = true
    const { mode, projectId: id } = selection
    try {
      if (mode === 'configure') await api.invoke('projectTasks.setBuild', id, task)
      else await run(id, task, mode === 'build')
    } catch (error) { if (currentProject.current === id) onError(errText(error)) }
    finally { pending.current = false }
  }

  return { open, choose, close: () => setSelection(undefined), selection: selection?.projectId === projectId ? selection : undefined,
    launched: launched?.projectId === projectId ? launched : undefined,
    attached: (terminal: ProjectTaskTerminal) => setLaunched(current => current === terminal ? undefined : current) }
}
