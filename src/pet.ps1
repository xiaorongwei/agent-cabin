# Draws the characters that visit your desktop. Started by src/pet.mjs, which sends one JSON line per change.
# Keep this file ASCII: Windows PowerShell 5.1 reads it with the system code page. All wording comes from the cabin.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
Add-Type -Namespace Cabin -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);'

$SlotWidth = 256
$people = @{}      # id -> @{ Win; Slot; Json; Leaving }
$latest = @()      # what the cabin last asked for
$drawings = $null  # SVG text per kind
$labels = $null
$moving = [Windows.SystemParameters]::ClientAreaAnimation  # off when Windows is set to show less motion

[xml]$layout = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Width="256" SizeToContent="Height" WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="NoResize"
  Topmost="True" ShowInTaskbar="False" ShowActivated="False" FontFamily="Microsoft JhengHei UI" UseLayoutRounding="True">
  <Window.Resources>
    <Style TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/><Setter Property="FontSize" Value="13"/><Setter Property="Foreground" Value="#43301F"/><Setter Property="Background" Value="#FFFAF0"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="b" Background="{TemplateBinding Background}" BorderBrush="#8C5E38" BorderThickness="1.5" CornerRadius="8" Padding="11,4"><ContentPresenter HorizontalAlignment="Center"/></Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="#43301F"/><Setter TargetName="b" Property="Opacity" Value="0.88"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
  </Window.Resources>
  <StackPanel>
    <Border x:Name="Bubble" Background="#FFFAF0" BorderThickness="2" CornerRadius="14" Padding="14,10,14,12" Margin="8,4,8,0">
      <StackPanel>
        <TextBlock x:Name="Who" FontSize="13" Foreground="#6B4A30" TextTrimming="CharacterEllipsis"/>
        <TextBlock x:Name="Say" FontSize="16" FontWeight="Bold" Foreground="#43301F" TextWrapping="Wrap" Margin="0,2,0,9"/>
        <StackPanel Orientation="Horizontal"><Button x:Name="Go" Background="#8C5E38" Foreground="#FFFFFF" Margin="0,0,8,0"/><Button x:Name="Ok"/></StackPanel>
      </StackPanel>
    </Border>
    <Path x:Name="Tail" Data="M0,0 L9,11 L18,0" Fill="#FFFAF0" StrokeThickness="2" HorizontalAlignment="Center" Margin="0,-2,0,0"/>
    <Viewbox x:Name="Body" Height="124" HorizontalAlignment="Center" Cursor="Hand" RenderTransformOrigin="0.5,1"><Canvas x:Name="Figure" Width="140" Height="150"/></Viewbox>
  </StackPanel>
</Window>
'@

function Send-Seen($id) { [Console]::Out.WriteLine((ConvertTo-Json @{ seen = $id } -Compress)); [Console]::Out.Flush() }

# Turns the cabin's SVG drawings (path, circle, ellipse, rect, g) into WPF shapes.
function Add-Drawing($parent, $node, $look, $hide, $tone) {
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
      if ($class -eq 'arm-up' -and $moving) {
        $turn = New-Object Windows.Media.RotateTransform 0, 108, 100
        $group.RenderTransform = $turn
        $wave = New-Object Windows.Media.Animation.DoubleAnimation 0, -16, ([TimeSpan]::FromSeconds(0.4))
        $wave.AutoReverse = $true
        $wave.RepeatBehavior = New-Object Windows.Media.Animation.RepeatBehavior 25  # about 20 seconds, then it just holds its hand up
        $turn.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $wave)
      }
      Add-Drawing $group $n $mine $hide $tone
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
    [void]$parent.Children.Add($shape)
  }
}

function Set-Person($win, $p) {
  $color = [Windows.Media.BrushConverter]::new().ConvertFromInvariantString($(if ($p.pose -eq 'done') { '#5E9A24' } else { '#C0392B' }))
  $win.FindName('Bubble').BorderBrush = $color
  $win.FindName('Tail').Stroke = $color
  $win.FindName('Who').Text = $p.name
  $win.FindName('Say').Text = $p.text
  $win.Title = "$($p.name) $($p.text)"
  $win.FindName('Go').Content = $labels.go
  $win.FindName('Go').Visibility = if ($p.link) { 'Visible' } else { 'Collapsed' }
  $win.FindName('Ok').Content = $labels.ok
  $figure = $win.FindName('Figure')
  $figure.Children.Clear()
  Add-Drawing $figure ([xml]$drawings.($p.source)).DocumentElement @{ 'fill' = '#000000'; 'stroke' = 'none'; 'stroke-width' = '1'; 'stroke-linecap' = 'butt'; 'stroke-linejoin' = 'miter' } $p.hide $p.tone
}

# Walks a window sideways, waddling on the way.
function Move-Person($win, $to, $opacity) {
  if (-not $moving) { $win.Left = $to; $win.Opacity = $opacity; return }
  $time = [TimeSpan]::FromSeconds(1.3)
  $walk = New-Object Windows.Media.Animation.DoubleAnimation $win.Left, $to, $time
  $walk.FillBehavior = 'Stop'
  $win.Left = $to
  $win.BeginAnimation([Windows.Window]::LeftProperty, $walk)
  $fade = New-Object Windows.Media.Animation.DoubleAnimation $opacity, $time
  $fade.Add_Completed({ foreach ($e in @($people.Values)) { if ($e.Leaving -and $e.Win.Opacity -lt 0.05) { Close-Person $e } } })
  $win.BeginAnimation([Windows.Window]::OpacityProperty, $fade)
  $turn = New-Object Windows.Media.RotateTransform
  $win.FindName('Body').RenderTransform = $turn
  $waddle = New-Object Windows.Media.Animation.DoubleAnimation -5, 5, ([TimeSpan]::FromSeconds(0.1625))
  $waddle.AutoReverse = $true
  $waddle.RepeatBehavior = New-Object Windows.Media.Animation.RepeatBehavior 4
  $waddle.FillBehavior = 'Stop'
  $turn.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $waddle)
}

function Close-Person($e) {
  $people.Remove($e.Id)
  $e.Win.Close()
}

function Add-Person($p, $json) {
  $area = [Windows.SystemParameters]::WorkArea
  $slot = 0
  while (@($people.Values | Where-Object { $_.Slot -eq $slot }).Count) { $slot++ }
  $win = [Windows.Markup.XamlReader]::Load((New-Object Xml.XmlNodeReader $layout))
  $win.Owner = $owner
  $win.Tag = @{ Id = $p.id; Link = $p.link }
  Set-Person $win $p
  $win.Add_SizeChanged({ $this.Top = [Windows.SystemParameters]::WorkArea.Bottom - $this.ActualHeight + 4 })
  $visit = {
    $t = [Windows.Window]::GetWindow($this).Tag
    if ($t.Link -match '^(claude|codex|vscode)://') { Start-Process $t.Link }
    Send-Seen $t.Id
  }
  $win.FindName('Go').Add_Click($visit)
  $win.FindName('Body').Add_MouseLeftButtonUp($visit)
  $win.FindName('Ok').Add_Click({ Send-Seen ([Windows.Window]::GetWindow($this).Tag.Id) })
  $win.Opacity = 0
  $win.Left = $area.Right - 40
  $win.Top = $area.Bottom - 250
  $people[$p.id] = @{ Id = $p.id; Win = $win; Slot = $slot; Json = $json; Leaving = $false }
  $win.Show()
  Move-Person $win ($area.Right - $SlotWidth * ($slot + 1) - 6) 1
}

function Update-Desk {
  $state = 0
  [void][Cabin.Shell]::SHQueryUserNotificationState([ref]$state)
  $show = if ($state -in 2, 3, 4) { @() } else { $latest }  # stay away from full-screen videos, games and presentations
  foreach ($p in $show) {
    $json = ConvertTo-Json $p -Compress
    $e = $people[$p.id]
    if ($e -and $e.Leaving) { continue }  # comes back once it is out of sight
    if (-not $e) { Add-Person $p $json }
    elseif ($e.Json -ne $json) { $e.Json = $json; $e.Win.Tag.Link = $p.link; Set-Person $e.Win $p }
  }
  foreach ($e in @($people.Values)) {
    if ($e.Leaving -or ($show | Where-Object { $_.id -eq $e.Id }) -or $e.Win.IsMouseOver) { continue }  # never leaves while you point at it
    $e.Leaving = $true
    if ($moving) { Move-Person $e.Win ([Windows.SystemParameters]::WorkArea.Right - 40) 0 } else { Close-Person $e }
  }
}

# An invisible owner keeps the characters out of the taskbar and Alt+Tab.
$owner = New-Object Windows.Window -Property @{ WindowStyle = 'ToolWindow'; ShowInTaskbar = $false; ShowActivated = $false; Width = 1; Height = 1; Left = -32000; Top = -32000 }
$owner.Show()
$owner.Hide()

$in = New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::ASCII)
$reading = $in.ReadLineAsync()
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(200)
$timer.Add_Tick({
  while ($script:reading.IsCompleted) {
    $line = $script:reading.Result
    if ($null -eq $line) { [Windows.Threading.Dispatcher]::ExitAllFrames(); $script:timer.Stop(); return }  # the cabin has closed
    $msg = ConvertFrom-Json $line
    if ($msg.drawings) { $script:drawings = $msg.drawings; $script:labels = $msg.labels }
    if ($null -ne $msg.people) { $script:latest = @($msg.people) }
    $script:reading = $script:in.ReadLineAsync()
  }
  Update-Desk
})
$timer.Start()
[Windows.Threading.Dispatcher]::Run()
