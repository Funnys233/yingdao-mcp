[CmdletBinding()]
param(
    [ValidateSet('inspect', 'search-open', 'click-tab', 'switch-section', 'close-studio')]
    [string]$Action = 'inspect',
    [ValidateSet('', 'app', 'acquired', 'activity')]
    [string]$Section = '',
    [string]$Query = '',
    [int]$TabIndex = -1,
    [int]$WaitMs = 1500,
    [switch]$AutoCloseStudio
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ShadowBotNative {
    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    public const uint WM_CLOSE = 0x0010;

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);

    public const int SW_RESTORE = 9;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;

    public static void LeftClick(int x, int y) {
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(80);
        mouse_event(MOUSEEVENTF_LEFTDOWN, x, y, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(40);
        mouse_event(MOUSEEVENTF_LEFTUP, x, y, 0, UIntPtr.Zero);
    }

    public static void DoubleClick(int x, int y) {
        LeftClick(x, y);
        System.Threading.Thread.Sleep(110);
        LeftClick(x, y);
    }
}
"@

[void][ShadowBotNative]::SetProcessDPIAware()

function Get-RectObject {
    param([System.Windows.Rect]$Rect)
    if ($Rect.IsEmpty -or [double]::IsInfinity($Rect.X) -or [double]::IsInfinity($Rect.Y) -or [double]::IsInfinity($Rect.Width) -or [double]::IsInfinity($Rect.Height)) {
        return [ordered]@{ x = 0; y = 0; width = 0; height = 0; centerX = 0; centerY = 0; empty = $true }
    }
    return [ordered]@{
        x = [int][math]::Round($Rect.X)
        y = [int][math]::Round($Rect.Y)
        width = [int][math]::Round($Rect.Width)
        height = [int][math]::Round($Rect.Height)
        centerX = [int][math]::Round($Rect.X + ($Rect.Width / 2))
        centerY = [int][math]::Round($Rect.Y + ($Rect.Height / 2))
        empty = $false
    }
}

function Get-ShadowBotWindow {
    $procs = @(Get-Process -Name 'ShadowBot.Shell' -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) {
        throw 'ShadowBot.Shell process is not running.'
    }

    $root = [System.Windows.Automation.AutomationElement]::RootElement
    foreach ($p in $procs) {
        $cond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ProcessIdProperty,
            $p.Id
        )
        $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
        foreach ($w in $wins) {
            $rect = $w.Current.BoundingRectangle
            if ($w.Current.ClassName -eq 'Window' -and (($rect.Width -gt 200 -and $rect.Height -gt 200) -or $w.Current.Name -like '*影刀*')) {
                return [PSCustomObject]@{
                    ProcessId = $p.Id
                    Handle = [IntPtr]$w.Current.NativeWindowHandle
                    Element = $w
                    Rect = $rect
                }
            }
        }
        if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
            try {
                $mw = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
                if ($null -ne $mw) {
                    return [PSCustomObject]@{
                        ProcessId = $p.Id
                        Handle = $p.MainWindowHandle
                        Element = $mw
                        Rect = $mw.Current.BoundingRectangle
                    }
                }
            } catch {}
        }
    }
    throw 'Could not find main ShadowBot.Shell WPF window.'
}

function Bring-WindowToFront {
    param($Win)
    if ($Win.Handle -ne [IntPtr]::Zero) {
        [void][ShadowBotNative]::ShowWindow($Win.Handle, [ShadowBotNative]::SW_RESTORE)
        [void][ShadowBotNative]::SetForegroundWindow($Win.Handle)
        Start-Sleep -Milliseconds 450
    }
}

function Get-ElementTexts {
    param([System.Windows.Automation.AutomationElement]$Element)
    $textCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Text
    )
    $nodes = $Element.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond)
    $texts = New-Object System.Collections.Generic.List[string]
    foreach ($n in $nodes) {
        $val = [string]$n.Current.Name
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            $texts.Add($val.Trim())
        }
    }
    return $texts.ToArray()
}

function Get-SidebarSections {
    param([System.Windows.Automation.AutomationElement]$WindowElement)
    $svCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ClassNameProperty,
        'ScrollViewer'
    )
    $scrollViewers = $WindowElement.FindAll([System.Windows.Automation.TreeScope]::Descendants, $svCond)
    $sidebar = $null
    foreach ($sv in $scrollViewers) {
        $r = $sv.Current.BoundingRectangle
        if (-not $r.IsEmpty -and $r.Width -gt 120 -and $r.Width -lt 360 -and $r.Height -gt 400) {
            $sidebar = $sv
            break
        }
    }
    if ($null -eq $sidebar) { return @() }

    $sbRect = $sidebar.Current.BoundingRectangle
    $addCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
        'AddButton'
    )
    $addButtons = $sidebar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $addCond)
    $sorted = @($addButtons | ForEach-Object { $_ } | Sort-Object { $_.Current.BoundingRectangle.Y })

    $map = @(
        @{ key = 'app'; label = '我开发的应用' },
        @{ key = 'acquired'; label = '我获取的应用' },
        @{ key = 'activity'; label = '我开发的指令' }
    )
    $sections = New-Object System.Collections.Generic.List[object]
    for ($i = 0; $i -lt $sorted.Count -and $i -lt $map.Count; $i++) {
        $btnRect = Get-RectObject -Rect $sorted[$i].Current.BoundingRectangle
        if (-not $btnRect.empty) {
            $sections.Add([PSCustomObject]@{
                key = $map[$i].key
                label = $map[$i].label
                clickX = [int][math]::Round($sbRect.X + 90)
                clickY = $btnRect.centerY
                addButtonRect = $btnRect
            })
        }
    }
    return $sections.ToArray()
}

function Get-UiSnapshot {
    param([System.Windows.Automation.AutomationElement]$WindowElement)

    $all = $WindowElement.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
    )

    $winRect = $WindowElement.Current.BoundingRectangle
    $tabs = New-Object System.Collections.Generic.List[object]
    $searchBox = $null
    $items = New-Object System.Collections.Generic.List[object]

    foreach ($el in $all) {
        $ct = $el.Current.ControlType
        $cls = [string]$el.Current.ClassName
        $name = [string]$el.Current.Name
        $rect = $el.Current.BoundingRectangle

        if ($ct -eq [System.Windows.Automation.ControlType]::ListItem -and $name -like '*ModuleInfo*') {
            $texts = @(Get-ElementTexts -Element $el)
            $tabs.Add([PSCustomObject]@{
                index = $tabs.Count
                texts = $texts
                rect = Get-RectObject -Rect $rect
            })
        }
        elseif ($ct -eq [System.Windows.Automation.ControlType]::Edit -and $cls -eq 'TextBox' -and $rect.Width -gt 40 -and $rect.Height -gt 15) {
            if ($null -eq $searchBox -or $rect.X -gt $searchBox.rect.x) {
                $searchBox = [PSCustomObject]@{
                    automationId = [string]$el.Current.AutomationId
                    className = $cls
                    rect = Get-RectObject -Rect $rect
                }
            }
        }
        elseif ($ct -eq [System.Windows.Automation.ControlType]::ListItem) {
            $isAppVm = $name -like '*AppItemViewModel*'
            $isMainListRow = ($null -ne $rect) -and ($rect -is [System.Windows.Rect]) -and (-not $rect.IsEmpty) -and ($rect.X -gt ($winRect.X + 300)) -and ($rect.Y -gt ($winRect.Y + 120)) -and ($rect.Width -gt 400) -and ($rect.Height -ge 48) -and ($rect.Height -le 140)
            if ($isAppVm -or ($isMainListRow -and ($name -like '*ViewModel*' -or $name -eq ''))) {
                $texts = @(Get-ElementTexts -Element $el)
                if ($texts.Count -gt 0) {
                    $items.Add([PSCustomObject]@{
                        index = $items.Count
                        name = $texts[0]
                        itemClass = $name
                        texts = $texts
                        rect = Get-RectObject -Rect $rect
                    })
                }
            }
        }
    }

    return [PSCustomObject]@{
        tabs = $tabs.ToArray()
        sidebarSections = @(Get-SidebarSections -WindowElement $WindowElement)
        searchBox = $searchBox
        items = $items.ToArray()
    }
}

function Invoke-SwitchSection {
    param(
        [System.Windows.Automation.AutomationElement]$WindowElement,
        [string]$TargetSection
    )
    $sections = @(Get-SidebarSections -WindowElement $WindowElement)
    $target = $sections | Where-Object { $_.key -eq $TargetSection } | Select-Object -First 1
    if ($null -eq $target) {
        throw "Sidebar section '$TargetSection' was not found. Found: $(($sections | ForEach-Object { $_.key }) -join ', ')"
    }
    [ShadowBotNative]::LeftClick($target.clickX, $target.clickY)
    Start-Sleep -Milliseconds 600
    # Wait briefly if the section switch triggers a list reload
    return $target
}

function Test-IsStudioDesigner {
    param($Win)
    if ($null -eq $Win) { return $false }
    $title = [string]$Win.Element.Current.Name
    return ($title -like '*设计器*' -or $title -like '*Studio*')
}

function Close-StudioDesigner {
    param(
        $Win,
        [int]$TimeoutMs = 10000
    )
    if (-not (Test-IsStudioDesigner -Win $Win)) {
        return [PSCustomObject]@{ closed = $false; reason = 'not_in_studio'; window = $Win }
    }
    $prevTitle = [string]$Win.Element.Current.Name
    $wp = $null
    if ($Win.Element.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) {
        $wp.Close()
    } elseif ($Win.Handle -ne [IntPtr]::Zero) {
        [void][ShadowBotNative]::PostMessage($Win.Handle, [ShadowBotNative]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    } else {
        throw 'Studio Designer window supports neither WindowPattern nor valid native handle.'
    }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
        Start-Sleep -Milliseconds 350
        try {
            $cur = Get-ShadowBotWindow
            if (-not (Test-IsStudioDesigner -Win $cur)) {
                $secs = @(Get-SidebarSections -WindowElement $cur.Element)
                if ($secs.Count -gt 0) {
                    Start-Sleep -Milliseconds 700
                    Bring-WindowToFront -Win $cur
                    return [PSCustomObject]@{
                        closed = $true
                        previousTitle = $prevTitle
                        newTitle = [string]$cur.Element.Current.Name
                        window = $cur
                    }
                }
            }
        } catch {
            # Transient window handoff while Studio closes and Console list renders
        }
    }
    throw "Timed out waiting for ShadowBot main console list after closing Studio Designer ('$prevTitle')."
}

$win = Get-ShadowBotWindow

switch ($Action) {
    'close-studio' {
        $res = Close-StudioDesigner -Win $win
        $newWin = $res.window
        $snap = Get-UiSnapshot -WindowElement $newWin.Element
        [PSCustomObject]@{
            ok = $true
            action = 'close-studio'
            closed = $res.closed
            reason = if ($res.PSObject.Properties['reason']) { $res.reason } else { $null }
            previousTitle = if ($res.PSObject.Properties['previousTitle']) { $res.previousTitle } else { $null }
            windowTitle = [string]$newWin.Element.Current.Name
            windowRect = Get-RectObject -Rect $newWin.Rect
            sidebarSections = $snap.sidebarSections
        } | ConvertTo-Json -Depth 6
    }

    'inspect' {
        $snap = Get-UiSnapshot -WindowElement $win.Element
        [PSCustomObject]@{
            ok = $true
            action = 'inspect'
            processId = $win.ProcessId
            isStudioDesigner = (Test-IsStudioDesigner -Win $win)
            windowTitle = [string]$win.Element.Current.Name
            windowRect = Get-RectObject -Rect $win.Rect
            tabCount = @($snap.tabs).Count
            tabs = $snap.tabs
            sidebarSections = $snap.sidebarSections
            searchBox = $snap.searchBox
            itemCount = @($snap.items).Count
            items = $snap.items
        } | ConvertTo-Json -Depth 6
    }

    'click-tab' {
        if ($TabIndex -lt 0) {
            throw 'Please provide -TabIndex (0-based) for click-tab action.'
        }
        $closedStudio = $false
        if ($AutoCloseStudio -and (Test-IsStudioDesigner -Win $win)) {
            $cr = Close-StudioDesigner -Win $win
            $win = $cr.window
            $closedStudio = $cr.closed
        }
        $snap = Get-UiSnapshot -WindowElement $win.Element
        $tabs = @($snap.tabs)
        if ($TabIndex -ge $tabs.Count) {
            throw "TabIndex $TabIndex is out of range (found $($tabs.Count) tabs)."
        }
        $target = $tabs[$TabIndex]
        Bring-WindowToFront -Win $win
        [ShadowBotNative]::LeftClick($target.rect.centerX, $target.rect.centerY)
        Start-Sleep -Milliseconds 500
        [PSCustomObject]@{
            ok = $true
            action = 'click-tab'
            closedStudio = $closedStudio
            tabIndex = $TabIndex
            clicked = $target
        } | ConvertTo-Json -Depth 5
    }

    'switch-section' {
        if ([string]::IsNullOrWhiteSpace($Section)) {
            throw 'Please provide -Section (app | acquired | activity) for switch-section action.'
        }
        $closedStudio = $false
        if ($AutoCloseStudio -and (Test-IsStudioDesigner -Win $win)) {
            $cr = Close-StudioDesigner -Win $win
            $win = $cr.window
            $closedStudio = $cr.closed
        }
        Bring-WindowToFront -Win $win
        $clicked = Invoke-SwitchSection -WindowElement $win.Element -TargetSection $Section
        [PSCustomObject]@{
            ok = $true
            action = 'switch-section'
            closedStudio = $closedStudio
            section = $Section
            clicked = $clicked
        } | ConvertTo-Json -Depth 5
    }

    'search-open' {
        if ([string]::IsNullOrWhiteSpace($Query)) {
            throw 'Please provide -Query for search-open action.'
        }
        $closedStudio = $false
        if ($AutoCloseStudio -and (Test-IsStudioDesigner -Win $win)) {
            $cr = Close-StudioDesigner -Win $win
            $win = $cr.window
            $closedStudio = $cr.closed
        }
        $trimmedQuery = $Query.Trim()
        Bring-WindowToFront -Win $win

        if ($TabIndex -ge 0) {
            $snapTab = Get-UiSnapshot -WindowElement $win.Element
            $tabs = @($snapTab.tabs)
            if ($TabIndex -ge $tabs.Count) {
                throw "TabIndex $TabIndex is out of range (found $($tabs.Count) tabs)."
            }
            $t = $tabs[$TabIndex]
            [ShadowBotNative]::LeftClick($t.rect.centerX, $t.rect.centerY)
            Start-Sleep -Milliseconds 500
        }

        $switchedSection = $null
        if (-not [string]::IsNullOrWhiteSpace($Section)) {
            $switchedSection = Invoke-SwitchSection -WindowElement $win.Element -TargetSection $Section
        }

        $snapBefore = Get-UiSnapshot -WindowElement $win.Element
        if ($null -eq $snapBefore.searchBox) {
            throw 'Search TextBox was not found in ShadowBot.Shell window.'
        }

        $sb = $snapBefore.searchBox.rect
        [ShadowBotNative]::LeftClick($sb.centerX, $sb.centerY)
        Start-Sleep -Milliseconds 150

        [System.Windows.Forms.Clipboard]::SetText($trimmedQuery)
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        Start-Sleep -Milliseconds 80
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 80
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        Start-Sleep -Milliseconds $WaitMs

        $snapAfter = Get-UiSnapshot -WindowElement $win.Element
        $rows = @($snapAfter.items)
        $queryHasCopy = $trimmedQuery.Contains('副本')

        $exactMatches = @($rows | Where-Object { $_.name -eq $trimmedQuery })
        $chosen = $null
        $matchType = ''

        if ($exactMatches.Count -gt 0) {
            $chosen = $exactMatches[0]
            $matchType = 'exact'
        } else {
            $partial = @($rows | Where-Object {
                $_.name -and $_.name.Contains($trimmedQuery) -and ($queryHasCopy -or -not $_.name.Contains('--副本'))
            })
            if ($partial.Count -eq 0 -and -not $queryHasCopy) {
                $partial = @($rows | Where-Object { $_.name -and $_.name.Contains($trimmedQuery) })
            }
            if ($partial.Count -gt 0) {
                $chosen = $partial[0]
                $matchType = 'contains'
            }
        }

        if ($null -eq $chosen) {
            [PSCustomObject]@{
                ok = $false
                action = 'search-open'
                section = $Section
                switchedSection = $switchedSection
                query = $trimmedQuery
                message = 'No matching app/activity row found after search.'
                visibleItems = @($rows | Select-Object -First 15)
            } | ConvertTo-Json -Depth 6
            exit 1
        }

        [ShadowBotNative]::DoubleClick($chosen.rect.centerX, $chosen.rect.centerY)
        Start-Sleep -Milliseconds 600

        [PSCustomObject]@{
            ok = $true
            action = 'search-open'
            closedStudio = $closedStudio
            section = $Section
            switchedSection = $switchedSection
            query = $trimmedQuery
            matchType = $matchType
            clicked = $chosen
        } | ConvertTo-Json -Depth 5
    }
}
