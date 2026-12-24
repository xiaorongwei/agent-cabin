# Draws the characters on your desktop and the icon next to the clock. Started by src/pet.mjs, which sends one JSON line per change.
# Keep this file ASCII: Windows PowerShell 5.1 reads it with the system code page. All wording comes from the cabin.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing
Add-Type -Namespace Cabin -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);'

$SpeakWidth = 184
$size = 50         # how wide a character is
$people = @{}      # id -> everything about one character, see Add-Person
$latest = @()      # what the cabin last asked for
$spots = @{}       # id -> @{ X; Y }: you put this one here, so it stays
$last = @{}        # id -> where it was when it went home
$drag = $null
$beat = 0          # counts up every 150 ms
$due = $true
$drawings = $null  # SVG text per kind
$labels = $null
$moving = $true    # pets are meant to move, even when Windows animation effects are off; put them away from the tray instead
$random = New-Object Random
$scale = [Drawing.Graphics]::FromHwnd([IntPtr]::Zero).DpiX / 96

[xml]$layout = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Width="50" SizeToContent="Height" WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="NoResize"
  Topmost="True" ShowInTaskbar="False" ShowActivated="False" FontFamily="Microsoft JhengHei UI" UseLayoutRounding="True">
  <Window.Resources>
    <Style TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/><Setter Property="FontSize" Value="12"/><Setter Property="Foreground" Value="#43301F"/><Setter Property="Background" Value="#FFFAF0"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="b" Background="{TemplateBinding Background}" BorderBrush="#8C5E38" BorderThickness="1.5" CornerRadius="7" Padding="9,3"><ContentPresenter HorizontalAlignment="Center"/></Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="#43301F"/><Setter TargetName="b" Property="Opacity" Value="0.88"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
  </Window.Resources>
  <StackPanel>
    <Border x:Name="Bubble" Background="#FFFAF0" BorderThickness="2" CornerRadius="12" Padding="10,7,10,9" Margin="4,2,4,0">
      <StackPanel>
        <TextBlock x:Name="Who" FontSize="12" Foreground="#6B4A30" TextTrimming="CharacterEllipsis"/>
        <TextBlock x:Name="Say" FontSize="14" FontWeight="Bold" Foreground="#43301F" TextWrapping="Wrap" Margin="0,1,0,6"/>
        <StackPanel Orientation="Horizontal"><Button x:Name="Go" Background="#8C5E38" Foreground="#FFFFFF" Margin="0,0,6,0"/><Button x:Name="Ok"/></StackPanel>
      </StackPanel>
    </Border>
    <Path x:Name="Tail" Data="M0,0 L7,8 L14,0" Fill="#FFFAF0" StrokeThickness="2" HorizontalAlignment="Center" Margin="0,-2,0,0"/>
    <Viewbox x:Name="Body" HorizontalAlignment="Center" Cursor="Hand" RenderTransformOrigin="0.5,1" ToolTipService.InitialShowDelay="100" ToolTipService.ShowDuration="20000"><Canvas x:Name="Figure" Width="140" Height="152"/></Viewbox>
  </StackPanel>
</Window>
'@

function Send-Cabin($what) { [Console]::Out.WriteLine((ConvertTo-Json $what -Compress)); [Console]::Out.Flush() }

# Turns the cabin's SVG drawings (path, circle, ellipse, rect, g) into WPF shapes.
function Add-Drawing($parent, $node, $look, $hide, $tone, $e) {
  foreach ($n in $node.ChildNodes) {
    if ($n.NodeType -ne 'Element') { continue }
    $class = $n.GetAttribute('class')
    if ($class -and $hide -contains $class) { continue }
    $mine = $look.Clone()
    foreach ($k in 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin') { if ($n.HasAttribute($k)) { $mine[$k] = $n.GetAttribute($k) } }
    if ($class -eq 'scarf') { $mine['fill'] = $tone }
    if ($n.LocalName -eq 'g') {
      $group = New-Object Windows.Controls.Canvas
      [void]$parent.Children.Add($group)
      if ($class -in 'p-laptop', 'paws') { $e.Lap += $group }  # put away while walking
      if ($class -eq 'arm-up' -and $moving) {
        $turn = New-Object Windows.Media.RotateTransform 0, 108, 100
        $group.RenderTransform = $turn
        $wave = New-Object Windows.Media.Animation.DoubleAnimation 0, -16, ([TimeSpan]::FromSeconds(0.4))
        $wave.AutoReverse = $true
        $wave.RepeatBehavior = New-Object Windows.Media.Animation.RepeatBehavior 25  # about 20 seconds, then it just holds its hand up
        $turn.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $wave)
      }
      Add-Drawing $group $n $mine $hide $tone $e
      continue
    }
    $v = @{}
    foreach ($k in 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height') { $v[$k] = if ($n.HasAttribute($k)) { [double]::Parse($n.GetAttribute($k), [Globalization.CultureInfo]::InvariantCulture) } else { 0 } }
    $shape = New-Object Windows.Shapes.Path
    $shape.Data = switch ($n.LocalName) {
      'path' { [Windows.Media.Geometry]::Parse($n.GetAttribute('d')) }
      'circle' { New-Object Windows.Media.EllipseGeometry (New-Object Windows.Point $v.cx, $v.cy), $v.r, $v.r }
      'ellipse' { New-Object Windows.Media.EllipseGeometry (New-Object Windows.Point $v.cx, $v.cy), $v.rx, $v.ry }
      'rect' { New-Object Windows.Media.RectangleGeometry (New-Object Windows.Rect $v.x, $v.y, $v.width, $v.height), $v.rx, $v.rx }
    }
    $brush = [Windows.Media.BrushConverter]::new()
    if ($mine['fill'] -ne 'none') { $shape.Fill = $brush.ConvertFromInvariantString($mine['fill']) }
    if ($mine['stroke'] -ne 'none') {
      $shape.Stroke = $brush.ConvertFromInvariantString($mine['stroke'])
      $shape.StrokeThickness = [double]::Parse($mine['stroke-width'], [Globalization.CultureInfo]::InvariantCulture)
      if ($mine['stroke-linecap'] -eq 'round') { $shape.StrokeStartLineCap = 'Round'; $shape.StrokeEndLineCap = 'Round' }
      if ($mine['stroke-linejoin'] -eq 'round') { $shape.StrokeLineJoin = 'Round' }
    }
    if ($class -in 'tap-a', 'tap-b') { $shape.RenderTransform = New-Object Windows.Media.TranslateTransform; $e.Taps += $shape }
    if ($class -in 'foot-a', 'foot-b') { $shape.RenderTransform = New-Object Windows.Media.TranslateTransform; $e.Feet += $shape }
    if ($class -eq 'steam') { $e.Steam = $shape }
    [void]$parent.Children.Add($shape)
  }
}

# The part of a screen you can stand on. Uses the screen that holds the point, or the nearest one if that screen is gone.
function Get-Area($x, $y) {
  $a = [Windows.Forms.Screen]::FromPoint((New-Object Drawing.Point ([int]($x * $scale)), ([int]($y * $scale) - 5))).WorkingArea
  @{ L = $a.Left / $scale; T = $a.Top / $scale; R = $a.Right / $scale; B = $a.Bottom / $scale }
}
function Limit($x, $low, $high) { [Math]::Max($low, [Math]::Min($high, $x)) }

# Puts the window so that the feet are at Cx, Foot. Near an edge the bubble moves over and the character does not.
function Show-Spot($e) {
  $w = $e.Win.Width
  $a = Get-Area $e.Cx $e.Foot
  $left = Limit ($e.Cx - $w / 2) $a.L ($a.R - $w)
  $shift = $e.Cx - $left - $w / 2
  if ($shift -ne $e.Shift) {
    $e.Shift = $shift
    $e.Win.FindName('Body').Margin = New-Object Windows.Thickness ([Math]::Max(0, 2 * $shift)), 0, ([Math]::Max(0, -2 * $shift)), 0
    $s = Limit $shift (24 - $w / 2) ($w / 2 - 24)
    $e.Win.FindName('Tail').Margin = New-Object Windows.Thickness ([Math]::Max(0, 2 * $s)), -2, ([Math]::Max(0, -2 * $s)), 0
  }
  $e.Win.Left = $left
  $e.Win.Top = [Math]::Max($a.T, $e.Foot - $e.Win.ActualHeight)
}

function Set-Person($e, $p) {
  $win = $e.Win
  $e.P = $p
  $e.Speaking = [bool]$p.text
  $win.Width = if ($e.Speaking) { $SpeakWidth } else { $size }
  foreach ($part in 'Bubble', 'Tail') { $win.FindName($part).Visibility = if ($e.Speaking) { 'Visible' } else { 'Collapsed' } }
  $body = $win.FindName('Body')
  $body.Width = $size
  $body.Height = $size * 152 / 140
  $body.ToolTip = $p.tip
  $color = [Windows.Media.BrushConverter]::new().ConvertFromInvariantString($(if ($p.pose -eq 'done') { '#5E9A24' } else { '#C0392B' }))
  $win.FindName('Bubble').BorderBrush = $color
  $win.FindName('Tail').Stroke = $color
  $win.FindName('Who').Text = $p.name
  $win.FindName('Say').Text = $p.text
  $win.Title = $p.tip
  $win.FindName('Go').Content = $labels.go
  $win.FindName('Go').Visibility = if ($p.link) { 'Visible' } else { 'Collapsed' }
  $win.FindName('Ok').Content = $labels.ok
  $figure = $win.FindName('Figure')
  $figure.Children.Clear()
  $e.Taps = @(); $e.Feet = @(); $e.Lap = @(); $e.Steam = $null
  Add-Drawing $figure ([xml]$drawings.($p.source)).DocumentElement @{ 'fill' = '#000000'; 'stroke' = 'none'; 'stroke-width' = '1'; 'stroke-linecap' = 'butt'; 'stroke-linejoin' = 'miter' } $p.hide $p.tone $e
  $entering = $e.Walking -and $e.Speed -gt 100
  if (-not $entering) { Stop-Walk $e }
  Show-Spot $e
  if ($e.Speaking) { Find-Room $e }
}

function Start-Walk($e, $to, $speed) {
  if (-not $moving) { $e.Cx = $to; Show-Spot $e; return }
  $e.To = $to; $e.Speed = $speed; $e.Walking = $true
  foreach ($g in $e.Lap) { $g.Visibility = 'Hidden' }
  $script:clock.Restart()
  $script:mover.Start()
}

function Stop-Walk($e) {
  $e.Walking = $false
  foreach ($g in $e.Lap) { $g.Visibility = 'Visible' }
  foreach ($f in $e.Feet) { $f.RenderTransform.Y = 0 }
  $e.Turn.Angle = 0
  $e.Next = $beat + $(if ($e.P.pose -eq 'working') { $random.Next(60, 140) } else { $random.Next(35, 90) })
}

# A short walk every now and then. Whoever you put somewhere stays there.
function Start-Stroll($e) {
  $a = Get-Area $e.Cx $e.Foot
  foreach ($try in 1..6) {
    $to = $e.Cx + $random.Next(40, 220) * $(if ($random.Next(2)) { 1 } else { -1 })
    if ($to -lt $a.L + $size / 2 + 4 -or $to -gt $a.R - $size / 2 - 4) { continue }
    $taken = $people.Values | Where-Object { $_.Id -ne $e.Id -and [Math]::Abs($_.Foot - $e.Foot) -lt $size -and [Math]::Abs($(if ($_.Walking) { $_.To } else { $_.Cx }) - $to) -lt $size }
    if (-not $taken) { Start-Walk $e $to 35; return }
  }
  $e.Next = $beat + 30
}

# Walks aside when two bubbles would cover each other.
function Find-Room($e) {
  if ($spots[$e.Id]) { return }
  $a = Get-Area $e.Cx $e.Foot
  $low = $a.L + $SpeakWidth / 2; $high = $a.R - $SpeakWidth / 2; $gap = $SpeakWidth + 4
  $others = @($people.Values | Where-Object { $_.Id -ne $e.Id -and $_.Speaking -and -not $_.Leaving -and [Math]::Abs($_.Foot - $e.Foot) -lt 160 } | ForEach-Object { Limit $(if ($_.Walking) { $_.To } else { $_.Cx }) $low $high })
  $mine = Limit $(if ($e.Walking) { $e.To } else { $e.Cx }) $low $high
  if (-not ($others | Where-Object { [Math]::Abs($_ - $mine) -lt $gap })) { return }
  $free = @($others | ForEach-Object { $_ - $gap; $_ + $gap } | Where-Object { $x = $_; $x -ge $low -and $x -le $high -and -not ($others | Where-Object { [Math]::Abs($_ - $x) -lt $gap }) } | Sort-Object { [Math]::Abs($_ - $mine) })
  if ($free.Count) { Start-Walk $e $free[0] 160 }
}

# You let go of someone: it stays right there.
function Set-Down($e) {
  $a = Get-Area $e.Cx $e.Foot
  $e.Cx = [Math]::Round((Limit $e.Cx ($a.L + $size / 2) ($a.R - $size / 2)))
  $e.Foot = [Math]::Round((Limit $e.Foot ($a.T + $size * 152 / 140) $a.B))
  $spots[$e.Id] = @{ X = $e.Cx; Y = $e.Foot }
  Stop-Walk $e
  Show-Spot $e
  Send-Cabin @{ place = $e.Id; spot = @{ x = $e.Cx; y = $e.Foot } }
}

function Set-Free($id) {
  $spots.Remove($id)
  Send-Cabin @{ place = $id; spot = $null }
  $e = $people[$id]
  if (-not $e) { return }
  if ($moving) { $e.Fall = 1; $clock.Restart(); $mover.Start() } else { $e.Foot = (Get-Area $e.Cx $e.Foot).B; Show-Spot $e }
  $e.Next = $beat + 10
}

function Close-Person($e) {
  if (-not $spots[$e.Id]) { $last[$e.Id] = $e.Cx }
  $people.Remove($e.Id)
  $e.Win.Close()
}

function Set-Fade($win, $to) { $win.BeginAnimation([Windows.Window]::OpacityProperty, (New-Object Windows.Media.Animation.DoubleAnimation $to, ([TimeSpan]::FromSeconds(0.4)))) }

function Add-Person($p) {
  $area = [Windows.SystemParameters]::WorkArea
  $slot = 0
  while (@($people.Values | Where-Object { $_.Slot -eq $slot }).Count) { $slot++ }
  $win = [Windows.Markup.XamlReader]::Load((New-Object Xml.XmlNodeReader $layout))
  $win.Owner = $owner
  $win.Opacity = 0
  $spot = $spots[$p.id]
  $e = @{
    Id = $p.id; Win = $win; Slot = $slot; P = $p; Speaking = $false; Leaving = $false
    Cx = if ($spot) { $spot.X } elseif ($last.ContainsKey($p.id)) { $last[$p.id] } else { $area.Right - $size / 2 }
    Foot = if ($spot) { $spot.Y } else { $area.Bottom }
    Shift = 0; Walking = $false; To = 0; Speed = 0; Phase = 0; Fall = 0; Next = 0; Gone = 0
    Turn = New-Object Windows.Media.RotateTransform; Taps = @(); Feet = @(); Lap = @(); Steam = $null
  }
  $win.Tag = $e
  $people[$p.id] = $e
  $body = $win.FindName('Body')
  $body.RenderTransform = $e.Turn
  $win.Add_SizeChanged({ Show-Spot $this.Tag })
  $win.FindName('Go').Add_Click({ Open-Person ([Windows.Window]::GetWindow($this).Tag) })
  $win.FindName('Ok').Add_Click({ Send-Cabin @{ seen = [Windows.Window]::GetWindow($this).Tag.Id } })
  # A click visits. Holding and pulling carries it to a new place.
  $body.Add_MouseLeftButtonDown({
    $e = [Windows.Window]::GetWindow($this).Tag
    $at = [Windows.Forms.Cursor]::Position
    Stop-Walk $e
    $script:drag = @{ E = $e; X = $at.X; Y = $at.Y; Cx = $e.Cx; Foot = $e.Foot; Before = $at.X; Moved = $false }
    [void]$this.CaptureMouse()
  })
  $body.Add_MouseMove({
    $d = $script:drag
    if (-not $d) { return }
    $at = [Windows.Forms.Cursor]::Position
    if (-not $d.Moved -and [Math]::Abs($at.X - $d.X) -lt 5 -and [Math]::Abs($at.Y - $d.Y) -lt 5) { return }
    if (-not $d.Moved) { $d.Moved = $true; $d.E.Fall = 0; foreach ($g in $d.E.Lap) { $g.Visibility = 'Hidden' } }
    $d.E.Cx = $d.Cx + ($at.X - $d.X) / $scale
    $d.E.Foot = $d.Foot + ($at.Y - $d.Y) / $scale
    $d.E.Turn.Angle = Limit (0.6 * $d.E.Turn.Angle + ($at.X - $d.Before)) -18 18
    $d.Before = $at.X
    Show-Spot $d.E
  })
  $body.Add_MouseLeftButtonUp({
    $d = $script:drag
    $script:drag = $null
    $this.ReleaseMouseCapture()
    if ($d.Moved) { Set-Down $d.E } elseif ($d) { Open-Person $d.E }
  })
  $body.Add_LostMouseCapture({ $d = $script:drag; $script:drag = $null; if ($d.Moved) { Set-Down $d.E } })
  $menu = New-Object Windows.Controls.ContextMenu
  $menu.Tag = $p.id
  foreach ($k in 'open', 'free', 'away') { [void]$menu.Items.Add((New-Object Windows.Controls.MenuItem -Property @{ Header = $labels.$k })) }
  $menu.Items[0].Add_Click({ Send-Cabin @{ open = $true } })
  $menu.Items[1].Add_Click({ Set-Free $this.Parent.Tag })
  $menu.Items[2].Add_Click({ Send-Cabin @{ on = $false } })
  $menu.Add_Opened({ $this.Items[1].Visibility = if ($spots[$this.Tag]) { 'Visible' } else { 'Collapsed' } })
  $body.ContextMenu = $menu
  Set-Person $e $p
  $win.Show()
  Set-Fade $win 1
  if (-not $spot -and -not $last.ContainsKey($p.id)) {  # the first time, it walks in from the edge
    Start-Walk $e ($area.Right - 8 - $size / 2 - $slot * ($size + 14)) 160
    if ($e.Speaking) { Find-Room $e }
  }
}

function Open-Person($e) {
  if ($e.P.link -match '^(claude|codex|vscode)://') { Start-Process $e.P.link } elseif (-not $e.Speaking) { Send-Cabin @{ open = $true } }
  Send-Cabin @{ seen = $e.Id }
}

function Update-Desk {
  $state = 0
  [void][Cabin.Shell]::SHQueryUserNotificationState([ref]$state)
  $show = if ($state -in 2, 3, 4) { @() } else { $latest }  # stay away from full-screen videos, games and presentations
  foreach ($p in $show) {
    $e = $people[$p.id]
    if ($e -and $e.Leaving) { continue }  # comes back once it is out of sight
    if (-not $e) { Add-Person $p } elseif ($e.P.key -ne $p.key) { Set-Person $e $p } elseif ($e.P.tip -ne $p.tip) { $e.P = $p; $e.Win.FindName('Body').ToolTip = $p.tip }
  }
  foreach ($e in @($people.Values)) {
    if ($e.Leaving) { continue }
    if (-not ($show | Where-Object { $_.id -eq $e.Id }) -and -not $e.Win.IsMouseOver) {  # never leaves while you point at it
      $e.Leaving = $true
      $e.Gone = $beat + 3
      Set-Fade $e.Win 0
    } elseif (-not $spots[$e.Id] -and -not $e.Fall -and $drag.E -ne $e) {  # the taskbar may have moved
      $floor = (Get-Area $e.Cx $e.Foot).B
      if ($e.Foot -ne $floor) { $e.Foot = $floor; Show-Spot $e }
    }
  }
}

# The icon next to the clock: the way back to the cabin when its window is closed.
function Add-Tray($start, $sizes) {
  $script:tray = New-Object Windows.Forms.NotifyIcon
  $tray.Icon = New-Object Drawing.Icon (Join-Path $PSScriptRoot '..\public\icon.ico'), ([Windows.Forms.SystemInformation]::SmallIconSize)
  $tray.Text = $labels.title
  $menu = New-Object Windows.Forms.ContextMenuStrip
  $open = $menu.Items.Add($labels.open)
  $open.Font = New-Object Drawing.Font $open.Font, ([Drawing.FontStyle]::Bold)
  $open.Add_Click({ Send-Cabin @{ open = $true } })
  [void]$menu.Items.Add('-')
  $script:quotaItems = @(1..2 | ForEach-Object { $menu.Items.Add('') })  # what is left of Claude and Codex
  foreach ($item in $quotaItems) { $item.Add_Click({ Send-Cabin @{ open = $true } }) }
  [void]$menu.Items.Add('-')
  $script:petItem = $menu.Items.Add($labels.pets)
  $petItem.Add_Click({ Send-Cabin @{ on = -not $this.Checked } })
  $script:sizeItem = $menu.Items.Add($labels.size)
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $item = $sizeItem.DropDownItems.Add($labels.sizes[$i])
    $item.Tag = $sizes[$i]
    $item.Add_Click({ $script:size = $this.Tag; foreach ($e in @($people.Values)) { Set-Person $e $e.P }; Send-Cabin @{ size = $script:size } })
  }
  $script:startLink = Join-Path ([Environment]::GetFolderPath('Startup')) "$($labels.title).lnk"
  $script:startWith = $start
  $script:startItem = $menu.Items.Add($labels.startup)
  $startItem.Add_Click({ try { Set-Startup (-not (Test-Path -LiteralPath $script:startLink)) } catch { [Media.SystemSounds]::Hand.Play() } })
  [void]$menu.Items.Add('-')
  $menu.Items.Add($labels.quit).Add_Click({ Send-Cabin @{ quit = $true } })
  $menu.Add_Opening({
    $script:startItem.Checked = Test-Path -LiteralPath $script:startLink
    foreach ($item in $script:sizeItem.DropDownItems) { $item.Checked = $item.Tag -eq $script:size }
  })
  $tray.ContextMenuStrip = $menu
  $tray.Add_MouseClick({ if ($_.Button -eq 'Left') { Send-Cabin @{ open = $true } } })
  $tray.Add_BalloonTipClicked({ Send-Cabin @{ open = $true } })
  $tray.Visible = $true
}

function Set-Startup([bool]$on) {
  if (-not $on) { Remove-Item -LiteralPath $startLink; return }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($startLink)
  $link.TargetPath = $startWith.exe
  $link.Arguments = $startWith.args
  $link.WorkingDirectory = $startWith.dir
  $link.IconLocation = $startWith.icon
  $link.WindowStyle = 7
  $link.Save()
}

# An invisible owner keeps the characters out of the taskbar and Alt+Tab.
$owner = New-Object Windows.Window -Property @{ WindowStyle = 'ToolWindow'; ShowInTaskbar = $false; ShowActivated = $false; Width = 1; Height = 1; Left = -32000; Top = -32000 }
$owner.Show()
$owner.Hide()

$in = New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::ASCII)
$reading = $in.ReadLineAsync()
$clock = New-Object Diagnostics.Stopwatch
$mover = New-Object Windows.Threading.DispatcherTimer  # runs only while someone walks or falls
$mover.Interval = [TimeSpan]::FromMilliseconds(40)
$mover.Add_Tick({
  $dt = [Math]::Min(0.1, $script:clock.Elapsed.TotalSeconds)
  $script:clock.Restart()
  $busy = $false
  foreach ($e in @($people.Values)) {
    if ($script:drag.E -eq $e) { continue }
    if ($e.Fall) {
      $floor = (Get-Area $e.Cx $e.Foot).B
      $e.Fall += 1800 * $dt
      $e.Foot = [Math]::Min($floor, $e.Foot + $e.Fall * $dt)
      if ($e.Foot -ge $floor) { $e.Fall = 0 }
    } elseif ($e.Walking) {
      if ($e.Speed -lt 100 -and $e.Win.IsMouseOver) { Stop-Walk $e; continue }  # stands still so you can catch it
      $far = $e.To - $e.Cx
      $step = $e.Speed * $dt
      $e.Phase += $dt * $(if ($e.Speed -gt 100) { 16 } else { 9 })
      $swing = [Math]::Sin($e.Phase)
      $e.Turn.Angle = 4 * $swing
      if ($e.Feet.Count -eq 2) { $e.Feet[0].RenderTransform.Y = -9 * [Math]::Max(0, $swing); $e.Feet[1].RenderTransform.Y = -9 * [Math]::Max(0, -$swing) }
      if ([Math]::Abs($far) -le $step) { $e.Cx = $e.To; Stop-Walk $e } else { $e.Cx += [Math]::Sign($far) * $step }
    } else { continue }
    Show-Spot $e
    $busy = $busy -or $e.Fall -or $e.Walking
  }
  if (-not $busy) { $script:mover.Stop() }
})
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(150)
$timer.Add_Tick({
  while ($script:reading.IsCompleted) {
    $line = $script:reading.Result
    if ($null -eq $line) { [Windows.Threading.Dispatcher]::ExitAllFrames(); $script:timer.Stop(); return }  # the cabin has closed
    $msg = ConvertFrom-Json $line
    if ($msg.drawings) {
      $script:drawings = $msg.drawings
      $script:labels = $msg.labels
      $script:size = $msg.size
      foreach ($s in $msg.spots) { $spots[$s.id] = @{ X = $s.x; Y = $s.y } }
      Add-Tray $msg.start $msg.sizes
    }
    if ($null -ne $msg.people) {
      $script:latest = @($msg.people)
      $petItem.Checked = $msg.on
      if ($msg.quota.tip) { $tray.Text = $msg.quota.tip }
      for ($i = 0; $i -lt 2; $i++) { $quotaItems[$i].Text = $msg.quota.lines[$i]; $quotaItems[$i].Visible = [bool]$msg.quota.lines[$i] }
      $script:due = $true
    }
    if ($msg.ring) { try { (New-Object Media.SoundPlayer (Join-Path $env:SystemRoot 'Media\chimes.wav')).Play() } catch { } }
    if ($msg.tell) { $tray.ShowBalloonTip(10000, $msg.tell.name, $msg.tell.text, 'None') }
    $script:reading = $script:in.ReadLineAsync()
  }
  $script:beat++
  if ($script:due -or $beat % 7 -eq 0) { $script:due = $false; Update-Desk }
  foreach ($e in @($people.Values)) {
    if ($e.Leaving) { if ($beat -ge $e.Gone) { Close-Person $e }; continue }
    if (-not $moving -or $e.Walking -or $e.Fall -or $script:drag.E -eq $e) { continue }
    if ($e.Taps.Count -eq 2) { $e.Taps[0].RenderTransform.Y = -5 * ($beat % 2); $e.Taps[1].RenderTransform.Y = -5 * (1 - $beat % 2) }
    if ($e.Steam -and $beat % 7 -eq 0) { $e.Steam.Opacity = if ($e.Steam.Opacity -lt 1) { 1 } else { 0.35 } }
    if (-not $e.Speaking -and -not $spots[$e.Id] -and $beat -ge $e.Next -and -not $e.Win.IsMouseOver) { Start-Stroll $e }
  }
})
$timer.Start()
[Windows.Threading.Dispatcher]::Run()
if ($tray) { $tray.Visible = $false; $tray.Dispose() }  # or the icon stays behind
