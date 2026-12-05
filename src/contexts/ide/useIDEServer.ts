import { folderKeyOf, projectRelDir } from '@/utils/folderKey'
import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { homeDir } from '@tauri-apps/api/path'
import { useToast } from '@/components/ui/Toast'
import { useI18n } from '@/i18n'
import { usePreview } from '../PreviewContext'
import { sessionKey } from '@/lib/ideSession'

export interface UseIDEServerProps {
  target: { type: string; id: string; name: string; slug: string; folderKey?: string } | null
  /** key = sessão (aba + pasta) dona do texto; sem ela vale a sessão ativa */
  addConsoleLog: (text: string, type?: 'info' | 'error' | 'warn' | 'stdout', key?: string) => void
  setShowConsole: React.Dispatch<React.SetStateAction<boolean>>
  isSyncing: boolean
  /** Stack detectada no fileTree (Módulo 9.2 / 10.4). Default: 'nodejs'. */
  isJavaSpringProject?: boolean
  /** depois de um npm install que deu certo (a IDE versiona o package-lock.json) */
  onDepsInstalled?: () => Promise<void>
}

export function useIDEServer({
  target,
  addConsoleLog,
  setShowConsole,
  isSyncing,
  isJavaSpringProject = false,
  onDepsInstalled,
}: UseIDEServerProps) {
  const { t } = useI18n()
  const { toast } = useToast()
  const { openPreview } = usePreview()

  // ── Servidor Next.js: UM POR SESSÃO (aba de projeto + pasta). A porta é a primeira livre a partir da 3000 e fica ligada à sessão ──
  const activeKey = target ? sessionKey(target) : ''
  const [servers, setServers] = useState<Record<string, number>>({})
  const [stopping, setStopping] = useState<Record<string, boolean>>({})
  const [installingKey, setInstallingKey] = useState('')
  /** sessões cujo servidor ESTA janela iniciou (a IDE pode estar em duas janelas; cada uma só mexe nos seus) */
  const ownedRef = useRef<Set<string>>(new Set())
  const portsRef = useRef<Record<string, number>>({})
  const warmedRef = useRef<Set<string>>(new Set())
  const startingRef = useRef<Set<string>>(new Set())
  const installingRef = useRef('')
  // os ouvintes de eventos do desktop vivem uma vez só e leem sempre o valor mais recente
  const latest = useRef({ addConsoleLog, t, toast })
  latest.current = { addConsoleLog, t, toast }

  const devPort: number | undefined = activeKey ? servers[activeKey] : undefined
  const isStoppingServer = !!stopping[activeKey]
  const isInstalling = !!installingKey && installingKey === activeKey
  const devProcess = useMemo(() => (devPort !== undefined ? { port: devPort } : null), [devPort])

  // ── Spring Boot state (separado do Node.js) ──
  const [springProcess, setSpringProcess] = useState<any>(null)
  const [isStartingSpring, setIsStartingSpring] = useState(false)
  const [isStoppingSpring, setIsStoppingSpring] = useState(false)
  const [springPort, setSpringPort] = useState(8080)

  // ── Modals State ──
  const [nodePromptResolver, setNodePromptResolver] = useState<{ resolve: (val: boolean) => void } | null>(null)
  const [javaPromptResolver, setJavaPromptResolver] = useState<{ resolve: (val: boolean) => void } | null>(null)

  const getProjectPath = async () => {
    const home = await homeDir()
    return `${home.replace(/\\/g, '/')}/${projectRelDir(folderKeyOf(target))}`
  }

  const handleCheckNode = async (retryAction: () => void): Promise<boolean> => {
    try {
      await invoke('check_node_available')
      return true
    } catch (e: any) {
      addConsoleLog(`[Node Check] fallback para portatil: ${e}`, 'warn')
      const userWantsToInstall = await new Promise<boolean>((resolve) => {
        setNodePromptResolver({ resolve })
      })

      if (userWantsToInstall) {
        try {
          addConsoleLog('▶ Iniciando download do Node.js Portátil...', 'info')
          const { Command } = await import('@tauri-apps/plugin-shell')
          const psCommand = Command.create('powershell', [
            '-NoProfile', '-Command',
            `
            $ProgressPreference = 'SilentlyContinue';
            $url = 'https://nodejs.org/dist/v20.11.1/node-v20.11.1-win-x64.zip';
            $dir = "$env:USERPROFILE\\.metabuilder";
            if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
            if (Test-Path "$dir\\node20") { Remove-Item -Recurse -Force "$dir\\node20" }
            $zip = "$dir\\node20.zip";
            Write-Output 'Baixando Node.js v20... isso pode demorar alguns segundos dependendo da sua internet.';
            Invoke-WebRequest -Uri $url -OutFile $zip;
            Write-Output 'Download concluído. Extraindo arquivos...';
            Expand-Archive -Path $zip -DestinationPath $dir -Force;
            Remove-Item $zip;
            $extractedDir = Get-ChildItem -Path $dir -Directory -Filter 'node-v20*';
            Rename-Item -Path $extractedDir.FullName -NewName 'node20';
            Write-Output '✓ Node.js Portable instalado com sucesso no MetaBuilder!';
            `
          ])
          
          psCommand.on('close', async (data) => {
             if (data.code === 0) {
                toast('Node.js instalado com sucesso!', 'success')
                retryAction()
             } else {
                addConsoleLog(`✗ Falha ao instalar o Node (Código ${data.code})`, 'error')
                toast('Falha ao instalar o Node', 'error')
             }
          })

          psCommand.on('error', error => {
             addConsoleLog(`✗ Erro no script de instalação: ${error}`, 'error')
          })

          await psCommand.spawn()
          psCommand.stdout.on('data', line => addConsoleLog(line, 'stdout'))
          psCommand.stderr.on('data', line => addConsoleLog(line, 'error'))
          
          return false
        } catch (err: any) {
          addConsoleLog(`✗ Falha ao agendar instalação do Node: ${err?.message || err}`, 'error')
          return false
        }
      }
      return false
    }
  }

  // ──────────────────────────────────────────────────────
  // Node.js handlers (idênticos ao original — zero regressão)
  // ──────────────────────────────────────────────────────

  const handleInstall = async () => {
    if (!target || isInstalling || devProcess) return
    const key = activeKey
    if (installingRef.current) {
      toast(t('ide.console.build_other_running', 'Já há um Build em andamento em outra aba. Espere terminar.'), 'warning')
      return
    }
    installingRef.current = key
    setInstallingKey(key)
    setShowConsole(true)

    addConsoleLog(`▶ ${t('workspace_components.ide_local.checking_nodejs', 'Verificando Node.js...')}`, 'info', key)
    const nodeOk = await handleCheckNode(() => {
      installingRef.current = ''
      setInstallingKey('')
      handleInstall()
    })
    if (!nodeOk) {
      installingRef.current = ''
      setInstallingKey('')
      return
    }

    addConsoleLog(`▶ ${t('workspace_components.ide_local.starting_npm_install', 'Iniciando npm install...')}`, 'info', key)
    try {
      let projectPath = await getProjectPath()
      if (isJavaSpringProject) {
        projectPath = `${projectPath}/frontend`
      }
      const { listen } = await import('@tauri-apps/api/event')

      await new Promise<void>(async (resolve, reject) => {
        const unlistenLog = await listen<string>('nextjs-dev-log', (event) => {
          const text = event.payload
          const lower = text.toLowerCase()
          // o npm escreve avisos (npm warn deprecated...) no stderr, que chega com o prefixo "ERROR:": aviso não é erro
          const isNpmNotice = /npm (warn|notice)/.test(lower)
          const type = isNpmNotice ? 'warn' : lower.includes('error') ? 'error' : lower.includes('warn') ? 'warn' : 'stdout'
          addConsoleLog(text, type, key)
        })

        const unlistenInstall = await listen<boolean>('npm-install-done', (event) => {
          unlistenInstall()
          unlistenLog()
          if (event.payload) resolve()
          else reject(new Error('npm install falhou'))
        })

        try {
          await invoke('start_npm_install', { projectPath })
        } catch (e) {
          unlistenInstall()
          unlistenLog()
          reject(e)
        }
      })

      addConsoleLog(`✓ ${t('workspace_components.ide_local.deps_installed_success', 'Dependências instaladas com sucesso!')}`, 'info', key)
      // o lock de versões vai para o Git (falhar aqui não atrapalha o build)
      try { await onDepsInstalled?.() } catch { /* sem Git ou sem o arquivo */ }
    } catch (err: any) {
      addConsoleLog(`✗ Erro no build: ${err?.message || err}`, 'error', key)
      toast('Erro ao instalar dependências', 'error')
    } finally {
      installingRef.current = ''
      setInstallingKey('')
    }
  }

  /** O servidor desta sessão acabou (parado, fechado ou caiu): limpa a porta e avisa no console dela. Idempotente: o evento do desktop e o Stop podem chegar os dois. */
  const finishServer = (key: string, silent = false) => {
    if (!ownedRef.current.has(key)) return
    ownedRef.current.delete(key)
    delete portsRef.current[key]
    setServers(s => { const { [key]: _gone, ...rest } = s; return rest })
    setStopping(s => { const { [key]: _gone, ...rest } = s; return rest })
    if (!silent) latest.current.addConsoleLog(`■ ${latest.current.t('workspace_components.ide_local.server_stopped', 'Servidor encerrado.')}`, 'info', key)
  }

  // eventos do desktop: cada servidor de teste tem a chave da sessão (aba + pasta). Só os que ESTA janela iniciou são tratados (o evento vai a todas as janelas).
  useEffect(() => {
    let dead = false
    const offs: Array<() => void> = []
    ;(async () => {
      const { listen } = await import('@tauri-apps/api/event')
      const subs = [
        await listen<{ key: string; text: string; error: boolean }>('dev-server-log', (event) => {
          const { key, text, error } = event.payload
          if (!ownedRef.current.has(key)) return
          const lower = text.toLowerCase()
          const type = error ? (lower.includes('warn') ? 'warn' : 'error') : lower.includes('error') ? 'error' : lower.includes('warn') ? 'warn' : 'stdout'
          latest.current.addConsoleLog(text, type, key)

          if (!warmedRef.current.has(key) && lower.includes('ready in')) {
            warmedRef.current.add(key)
            latest.current.addConsoleLog(`⚙ ${latest.current.t('workspace_components.ide_local.compiling_app', 'Compilando a aplicação... Aguardando primeira resposta.')}`, 'info', key)
            void (async () => {
              for (let i = 0; i < 40; i++) {
                const port = portsRef.current[key]
                if (!port || !ownedRef.current.has(key)) return
                try {
                  const res = await fetch(`http://localhost:${port}`, { mode: 'no-cors', signal: AbortSignal.timeout(8000), cache: 'no-store' })
                  if (res.status === 0 || res.status < 500) {
                    latest.current.addConsoleLog(`✓ ${latest.current.t('workspace_components.ide_local.app_ready_port', 'Aplicação pronta em localhost:{port}').replace('{port}', String(port))}`, 'info', key)
                    latest.current.toast(latest.current.t('workspace_components.ide_local.server_ready_toast', 'Servidor pronto!'), 'success')
                    return
                  }
                } catch (_) {}
                await new Promise(r => setTimeout(r, 3000))
              }
            })()
          }
        }),
        await listen<{ key: string; port: number }>('dev-server-port', (event) => {
          const { key, port } = event.payload
          if (!ownedRef.current.has(key)) return
          portsRef.current[key] = port
          setServers(s => ({ ...s, [key]: port }))
        }),
        await listen<{ key: string; code: number | null }>('dev-server-exit', (event) => {
          warmedRef.current.delete(event.payload.key)
          finishServer(event.payload.key)
        }),
      ]
      if (dead) subs.forEach(off => off())
      else offs.push(...subs)
    })()
    return () => { dead = true; offs.forEach(off => off()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleStart = async () => {
    const key = activeKey
    if (!target || !key || servers[key] !== undefined || startingRef.current.has(key) || isInstalling) return
    startingRef.current.add(key)
    setShowConsole(true)
    try {
      addConsoleLog(`▶ ${t('workspace_components.ide_local.checking_nodejs', 'Verificando Node.js...')}`, 'info', key)
      const nodeOk = await handleCheckNode(() => {
        startingRef.current.delete(key)
        handleStart()
      })
      if (!nodeOk) return

      addConsoleLog(`▶ ${t('workspace_components.ide_local.starting_next_server', 'Iniciando servidor Next.js...')}`, 'info', key)
      let projectPath = await getProjectPath()
      if (isJavaSpringProject) {
        projectPath = `${projectPath}/frontend`
      }
      ownedRef.current.add(key)
      warmedRef.current.delete(key)
      // projeto Java: o backend só libera a origem http://localhost:3000 (CORS), então o frontend fica fixo na 3000; nos demais, a primeira porta livre a partir da 3000
      const port = await invoke<number>('dev_server_start', { key, projectPath, fixedPort: isJavaSpringProject ? 3000 : null })
      portsRef.current[key] = port
      setServers(s => ({ ...s, [key]: port }))
      addConsoleLog(`▶ ${t('ide.console.server_port', 'Servidor na porta {port}').replace('{port}', String(port))}`, 'info', key)
    } catch (err: any) {
      ownedRef.current.delete(key)
      const msg = String(err?.message || err)
      const busy = /^PORT_BUSY:(\d+)/.exec(msg)
      const text = busy
        ? t('ide.console.port_busy', 'A porta {port} está ocupada. O frontend de um projeto Java precisa da porta 3000 (o backend só libera essa origem): encerre quem a usa e tente de novo.').replace('{port}', busy[1])
        : msg === 'NO_FREE_PORT'
          ? t('ide.console.no_free_port', 'Nenhuma porta livre entre 3000 e 3099.')
          : msg
      addConsoleLog(`✗ ${t('ide.console.server_start_error', 'Erro ao iniciar servidor:')} ${text}`, 'error', key)
      toast(`${t('ide.console.server_start_error', 'Erro ao iniciar servidor:')} ${text}`, 'error')
    } finally {
      startingRef.current.delete(key)
    }
  }

  /** Encerra o servidor de uma sessão (Stop, fechar a aba, trocar a pasta). Silencioso quando é o fechamento. */
  const stopServerOf = async (key: string, silent = true) => {
    if (!ownedRef.current.has(key)) return
    try { await invoke('dev_server_stop', { key }) } catch { /* já parado */ }
    finishServer(key, silent)
  }

  const handleStop = async () => {
    const key = activeKey
    if (!key || servers[key] === undefined || stopping[key]) return
    setStopping(s => ({ ...s, [key]: true }))
    await stopServerOf(key, false)
  }

  /** Fechar a IDE (ou limpar o projeto): encerra os servidores que esta janela iniciou e o Spring Boot. Nunca toca nos de outra janela. */
  const stopAllServers = async () => {
    for (const key of Array.from(ownedRef.current)) await stopServerOf(key, true)
    if (springProcess) {
      try { await invoke('stop_spring_boot') } catch { /* já parado */ }
      setSpringProcess(null)
      setIsStoppingSpring(false)
      setIsStartingSpring(false)
    }
  }

  const handleOpenBrowser = async () => {
    const port = portsRef.current[activeKey]
    if (!port) return
    const url = `http://localhost:${port}`
    addConsoleLog(t('ide.console.opening_browser_port', '↗ Abrindo localhost:{port} no browser...').replace('{port}', String(port)), 'info')
    import('@tauri-apps/plugin-shell').then(({ open }) => {
      open(url)
    }).catch(() => {
      openPreview(url, `Preview: ${target?.name}`)
    })
  }

  // ──────────────────────────────────────────────────────
  // Spring Boot handlers (Módulo 9.4)
  // ──────────────────────────────────────────────────────

  const handleCheckJava = async (): Promise<boolean> => {
    try {
      await invoke('check_java_available')
      return true
    } catch (err: any) {
      addConsoleLog(`✗ JDK não encontrado: ${err?.message || err}`, 'error')
      toast('JDK 21 não encontrado no PATH. Instale o Adoptium Temurin 21.', 'error')
      return false
    }
  }

  const handleStartSpring = async () => {
    if (!target || springProcess || isStartingSpring) return
    setShowConsole(true)
    setIsStartingSpring(true)

    addConsoleLog(`▶ ${t('workspace_components.ide_local.checking_jdk', 'Verificando JDK...')}`, 'info')
    const javaOk = await handleCheckJava()
    if (!javaOk) {
      const userWantsDownload = await new Promise<boolean>((resolve) => {
        setJavaPromptResolver({ resolve })
      })
      setJavaPromptResolver(null)

      if (userWantsDownload) {
        try {
          addConsoleLog('▶ Iniciando download do Java 21 Portátil...', 'info')
          const { Command } = await import('@tauri-apps/plugin-shell')
          const psCommand = Command.create('powershell', [
            '-NoProfile', '-Command',
            `
            $ProgressPreference = 'SilentlyContinue';
            $url = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.4%2B7/OpenJDK21U-jdk_x64_windows_hotspot_21.0.4_7.zip';
            $dir = "$env:USERPROFILE\\.metabuilder";
            if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
            if (Test-Path "$dir\\jdk21") { Remove-Item -Recurse -Force "$dir\\jdk21" }
            $zip = "$dir\\jdk21.zip";
            Write-Output 'Baixando JDK 21... isso pode demorar alguns minutos dependendo da sua internet.';
            Invoke-WebRequest -Uri $url -OutFile $zip;
            Write-Output 'Download concluído. Extraindo arquivos...';
            Expand-Archive -Path $zip -DestinationPath $dir -Force;
            Remove-Item $zip;
            $extractedDir = Get-ChildItem -Path $dir -Directory -Filter 'jdk-21*';
            Rename-Item -Path $extractedDir.FullName -NewName 'jdk21';
            Write-Output '✓ JDK 21 Portable instalado com sucesso no MetaBuilder!';
            `
          ])
          
          psCommand.on('close', async (data) => {
             if (data.code === 0) {
                toast('Java instalado com sucesso!', 'success')
                // Tenta iniciar o Spring novamente agora que o Java está instalado
                setIsStartingSpring(false)
                handleStartSpring()
             } else {
                addConsoleLog(`✗ Falha ao instalar o Java (Código ${data.code})`, 'error')
                toast('Falha ao instalar o Java', 'error')
                setIsStartingSpring(false)
             }
          })

          psCommand.on('error', error => {
             addConsoleLog(`✗ Erro no script de instalação: ${error}`, 'error')
             setIsStartingSpring(false)
          })

          const child = await psCommand.spawn()
          
          const { listen } = await import('@tauri-apps/api/event')
          const unlistenStdout = await listen<string>('plugin:shell://stdout', (e) => {
             // O payload pode vir num formato diferente se não usarmos stdout/stderr nativo, 
             // mas o tauri_plugin_shell Command também emite eventos 'out' e 'err' direto no objeto js
          })
          
          // O objeto CommandChild do Tauri já recebe os eventos .on('close') definidos acima, 
          // mas para ver o output no console:
          psCommand.stdout.on('data', line => addConsoleLog(line, 'stdout'))
          psCommand.stderr.on('data', line => addConsoleLog(line, 'error'))
          
          return
        } catch (e: any) {
          addConsoleLog(`✗ Falha ao agendar instalação do Java: ${e?.message || e}`, 'error')
          setIsStartingSpring(false)
          return
        }
      } else {
        setIsStartingSpring(false)
        return
      }
    }

    addConsoleLog(`▶ ${t('workspace_components.ide_local.starting_spring_boot', 'Iniciando Spring Boot backend...')}`, 'info')
    try {
      const baseProjectPath = await getProjectPath()
      // Em modo java-spring, o backend fica em <project>/backend/
      const projectPath = `${baseProjectPath}/backend`

      const { listen } = await import('@tauri-apps/api/event')
      let springReady = false

      const unlisten = await listen<string>('spring-boot-log', (event) => {
        const text = event.payload
        const lower = text.toLowerCase()
        // Maven emite muito na stderr — classificar corretamente
        const isError = lower.includes('build failure') || lower.includes('error]')
        const isWarn = lower.includes('warn')
        const type = isError ? 'error' : isWarn ? 'warn' : 'stdout'
        addConsoleLog(text, type)

        // Detectar que o Spring Boot está pronto
        if (!springReady && (lower.includes('started') && lower.includes('seconds'))) {
          springReady = true
          setIsStartingSpring(false)
          addConsoleLog(`✓ ${t('workspace_components.ide_local.spring_boot_ready', 'Spring Boot pronto em http://localhost:{port}').replace('{port}', String(springPort))}`, 'info')
          addConsoleLog(`✓ Swagger UI: http://localhost:${springPort}/swagger-ui.html`, 'info')
          toast(t('workspace_components.ide_local.spring_boot_ready_toast', 'Spring Boot pronto!'), 'success')
        }

        if (lower.includes('encerrado com código') || lower.includes('terminated with code') || lower.includes('terminado con código')) {
          setSpringProcess(null)
          setIsStoppingSpring(false)
          setIsStartingSpring(false)
          addConsoleLog(`■ ${t('workspace_components.ide_local.spring_boot_stopped', 'Spring Boot encerrado.')}`, 'info')
          unlisten()
        }
      })

      await invoke('start_spring_boot', { projectPath })

      setSpringProcess({
        kill: async () => {
          setIsStoppingSpring(true)
          await invoke('stop_spring_boot')
          setTimeout(() => {
            setSpringProcess(null)
            setIsStoppingSpring(false)
          }, 5000)
        }
      } as any)

    } catch (err: any) {
      addConsoleLog(`✗ ${t('workspace_components.ide_local.error_starting_spring_boot', 'Erro ao iniciar Spring Boot:')} ${err?.message || err}`, 'error')
      toast(`Erro ao iniciar Spring Boot: ${err?.message || err}`, 'error')
    } finally {
      setIsStartingSpring(false)
    }
  }

  const handleStopSpring = async () => {
    if (!springProcess || isStoppingSpring) return
    springProcess.kill()
  }

  const handleOpenSpringSwagger = async () => {
    const url = `http://localhost:${springPort}/swagger-ui.html`
    addConsoleLog(`↗ ${t('workspace_components.ide_local.opening_swagger', 'Abrindo Swagger UI em {url}').replace('{url}', url)}`, 'info')
    import('@tauri-apps/plugin-shell').then(({ open }) => {
      open(url)
    }).catch(() => {
      openPreview(url, 'Swagger UI')
    })
  }

  return {
    // Node.js (um servidor por sessão)
    devProcess,
    devPort,
    isStoppingServer,
    isInstalling,
    handleInstall,
    handleStart,
    handleStop,
    handleOpenBrowser,
    stopServerOf,
    stopAllServers,
    /** sessões com servidor de teste rodando (para avisar ao fechar a aba) */
    runningServerKeys: Object.keys(servers),
    getProjectPath,
    isJavaSpringProject,
    nodePromptResolver,
    setNodePromptResolver,
    javaPromptResolver,
    setJavaPromptResolver,
    // Spring Boot
    springProcess,
    setSpringProcess,
    isStartingSpring,
    isStoppingSpring,
    springPort,
    setSpringPort,
    handleStartSpring,
    handleStopSpring,
    handleOpenSpringSwagger,
  }
}
