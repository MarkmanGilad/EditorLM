<#
EditorLM live Office editing through the user's running Word, Excel or PowerPoint.

Called by office-live.py only when the document is open in its Office application.
Edits use Range objects (never the user's Selection), are checked against the text the
agent read, run as one named Word undo step, and appear as tracked changes by EditorLM.
The document is never saved or closed here: saving stays the user's decision.
#>
param(
  [Parameter(Mandatory = $true)][string]$RequestPath,
  [Parameter(Mandatory = $true)][string]$ResponsePath
)
$ErrorActionPreference = 'Stop'
$request = Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$deadline = (Get-Date).AddSeconds(40)
$author = 'EditorLM'
$initials = 'ELM'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("00000016-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IEditorLMOleMessageFilter {
  [PreserveSig] int HandleInComingCall(int callType, IntPtr caller, int tickCount, IntPtr interfaceInfo);
  [PreserveSig] int RetryRejectedCall(IntPtr callee, int tickCount, int rejectType);
  [PreserveSig] int MessagePending(IntPtr callee, int tickCount, int pendingType);
}
public class EditorLMMessageFilter : IEditorLMOleMessageFilter {
  [DllImport("Ole32.dll")] private static extern int CoRegisterMessageFilter(IEditorLMOleMessageFilter filter, out IEditorLMOleMessageFilter previous);
  public static void Register() { IEditorLMOleMessageFilter previous; CoRegisterMessageFilter(new EditorLMMessageFilter(), out previous); }
  public static void Revoke() { IEditorLMOleMessageFilter previous; CoRegisterMessageFilter(null, out previous); }
  int IEditorLMOleMessageFilter.HandleInComingCall(int callType, IntPtr caller, int tickCount, IntPtr interfaceInfo) { return 0; }
  // The Office app is busy (a dialog is open, it is saving): retry for up to 20 seconds.
  int IEditorLMOleMessageFilter.RetryRejectedCall(IntPtr callee, int tickCount, int rejectType) { return rejectType == 2 && tickCount < 20000 ? 250 : -1; }
  int IEditorLMOleMessageFilter.MessagePending(IntPtr callee, int tickCount, int pendingType) { return 2; }
}
'@

function Fail([string]$Code, [string]$Message) { throw [System.Exception]::new("EDITORLM_OFFICE|$Code|$Message") }

function New-List { return , (New-Object System.Collections.ArrayList) }

function Normalize-Text($Value) {
  if ($null -eq $Value) { return '' }
  $text = ([string]$Value).Replace([string][char]7, '')
  return (($text -split '\s+') | Where-Object { $_ -ne '' }) -join ' '
}

function Clean-Text($Value) {
  if ($null -eq $Value) { return '' }
  return ([string]$Value).TrimEnd([char]13, [char]7).Replace([string][char]11, "`n").Replace([string][char]13, "`n")
}

function Office-Text($Value) {
  # Agent newlines become manual line breaks inside one paragraph.
  return ([string]$Value).Replace("`r`n", "`n").Replace("`r", "`n").Replace("`n", [string][char]11)
}

function Get-Application([string]$ProgId) {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject($ProgId) } catch { return $null }
}

function Find-OpenDocument($Collection, [string]$Path) {
  foreach ($item in $Collection) {
    $full = [string]$item.FullName
    if ([string]::Equals($full, $Path, [StringComparison]::OrdinalIgnoreCase)) { return ,$item }
    # Office may expose a OneDrive URL. Match it to the requested local file
    # only when the sync provider supplies the corresponding URL and mount point.
    if ($full -notlike 'https://*') { continue }
    foreach ($key in Get-ChildItem -LiteralPath 'HKCU:\Software\SyncEngines\Providers\OneDrive' -ErrorAction SilentlyContinue) {
      $mount = $key.GetValue('MountPoint')
      $namespace = $key.GetValue('UrlNamespace')
      if (!$mount -or !$namespace) { continue }
      $prefix = $mount.TrimEnd('\') + '\'
      if (!$Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
      $parts = $Path.Substring($prefix.Length).Split('\') | ForEach-Object { [Uri]::EscapeDataString($_) }
      $expected = $namespace.TrimEnd('/') + '/' + ($parts -join '/')
      if ([Uri]$full -eq [Uri]$expected) { return ,$item }
    }
  }
  return $null
}

function Require-Document([string]$Kind, [string]$Path) {
  $progId = @{ word = 'Word.Application'; excel = 'Excel.Application'; powerpoint = 'PowerPoint.Application' }[$Kind]
  $app = Get-Application $progId
  if ($null -eq $app) { return $null }
  $collection = @{ word = { $app.Documents }; excel = { $app.Workbooks }; powerpoint = { $app.Presentations } }[$Kind]
  return Find-OpenDocument (& $collection) $Path
}

# ------------------------------------------------------------------ Word
function Word-ParagraphText($Doc, $Paragraph) {
  $range = $Paragraph.Range
  $text = [string]$range.Text
  if ($range.Revisions.Count -gt 0) {
    $builder = New-Object System.Text.StringBuilder
    $cursor = $range.Start
    foreach ($revision in $range.Revisions) {
      if ($revision.Type -ne 2) { continue }
      $start = [Math]::Max($revision.Range.Start, $range.Start)
      $end = [Math]::Min($revision.Range.End, $range.End)
      if ($start -gt $cursor) { [void]$builder.Append([string]$Doc.Range($cursor, $start).Text) }
      $cursor = [Math]::Max($cursor, $end)
    }
    if ($range.End -gt $cursor) { [void]$builder.Append([string]$Doc.Range($cursor, $range.End).Text) }
    $text = $builder.ToString()
  }
  return Clean-Text $text
}

function Word-StyleName($Paragraph) {
  try { return [string]$Paragraph.Style.NameLocal } catch { try { return [string]$Paragraph.Style } catch { return '' } }
}

function Word-Read($Doc, $Request) {
  $start = [Math]::Max(1, [int]($(if ($Request.start) { $Request.start } else { 1 })))
  $limit = [Math]::Min(2000, [Math]::Max(1, [int]($(if ($Request.limit) { $Request.limit } else { 400 }))))
  $items = New-List
  $index = 0
  $hash = [Security.Cryptography.SHA256]::Create()
  $all = New-Object System.Text.StringBuilder
  foreach ($paragraph in $Doc.Paragraphs) {
    $index++
    $text = Word-ParagraphText $Doc $paragraph
    [void]$all.Append($text).Append("`n")
    if ($index -lt $start -or $index -ge $start + $limit) { continue }
    $item = [ordered]@{ paragraph = $index; text = $text; style = (Word-StyleName $paragraph) }
    $level = [int]$paragraph.OutlineLevel
    if ($level -ge 1 -and $level -le 9) { $item.heading = $level }
    if ($paragraph.Range.Information(12)) { $item.inTable = $true }
    if ($paragraph.Range.Revisions.Count -gt 0) { $item.trackedChanges = $true }
    [void]$items.Add($item)
  }
  $controls = New-List
  foreach ($control in $Doc.ContentControls) {
    [void]$controls.Add([ordered]@{ tag = [string]$control.Tag; title = [string]$control.Title; text = (Clean-Text $control.Range.Text); placeholder = [bool]$control.ShowingPlaceholderText })
  }
  $editorlm = 0
  foreach ($revision in $Doc.Revisions) { if ([string]$revision.Author -eq $author) { $editorlm++ } }
  $digest = -join ($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($all.ToString())) | Select-Object -First 8 | ForEach-Object { $_.ToString('x2') })
  return [ordered]@{ paragraphCount = $index; start = $start; paragraphs = $items; contentControls = $controls; editorlmRevisions = $editorlm; version = $digest; route = 'live' }
}

function Word-Target($Doc, $Operation) {
  $index = $Operation.paragraph
  $count = $Doc.Paragraphs.Count
  if ($null -eq $index -or [int]$index -lt 1 -or [int]$index -gt $count) { Fail 'office_paragraph_missing' "Paragraph $index does not exist (document has $count). Read the document again." }
  if ($null -eq $Operation.PSObject.Properties['expected_text']) { Fail 'office_expected_text_required' 'Each operation needs expected_text: the paragraph text you read.' }
  $paragraph = $Doc.Paragraphs.Item([int]$index)
  if ((Normalize-Text (Word-ParagraphText $Doc $paragraph)) -ne (Normalize-Text $Operation.expected_text)) {
    Fail 'office_text_changed' "Paragraph $index changed since it was read; nothing was overwritten. Read it again and propose the change anew."
  }
  return $paragraph
}

function Word-FindRange($Doc, $Paragraph, [string]$Find) {
  $text = Word-ParagraphText $Doc $Paragraph
  $count = ([regex]::Matches($text, [regex]::Escape($Find))).Count
  if ($count -eq 0) { Fail 'office_find_missing' 'The text to change was not found in that paragraph.' }
  if ($count -gt 1) { Fail 'office_find_ambiguous' "The text to change appears $count times in that paragraph; give a longer, unique excerpt." }
  if ($Paragraph.Range.Revisions.Count -eq 0 -and $Find.IndexOf("`n") -lt 0) {
    $offset = $text.IndexOf($Find)
    return $Doc.Range($Paragraph.Range.Start + $offset, $Paragraph.Range.Start + $offset + $Find.Length)
  }
  if ($Find.Length -gt 250) { Fail 'office_find_too_long' 'This paragraph has tracked changes; give an excerpt of up to 250 characters.' }
  $range = $Paragraph.Range
  $search = $range.Find
  $search.ClearFormatting()
  $found = $search.Execute($Find.Replace('^', '^^'), $true, $false, $false, $false, $false, $true, 0)
  if (-not $found) { Fail 'office_find_missing' 'The text to change was not found in that paragraph.' }
  return $range
}

function Word-BodyRange($Doc, $Paragraph) { return $Doc.Range($Paragraph.Range.Start, $Paragraph.Range.End - 1) }

function Check-ControlText($Control, $Operation) {
  if ($Operation.expected_text -isnot [string]) {
    Fail 'office_expected_text_required' 'Repeat the content control text returned by word_read in expected_text.'
  }
  if (![string]::Equals((Clean-Text $Control.Range.Text), $Operation.expected_text, [StringComparison]::Ordinal)) {
    Fail 'office_text_changed' 'A matching content control has different text. Read the document again before editing.'
  }
}

function Word-Edit($Doc, $Request) {
  $operations = @($Request.operations)
  if ($operations.Count -eq 0) { Fail 'office_operation_invalid' 'operations must list at least one change.' }
  $track = $Request.track_changes -ne $false
  # Resolve and check every target against the document as it was read before changing anything.
  $targets = New-List
  foreach ($operation in $operations) {
    if ($operation.type -eq 'fill_content_control') {
      $controls = $Doc.SelectContentControlsByTag([string]$operation.tag)
      if ($controls.Count -eq 0) { Fail 'office_content_control_missing' "No content control has tag '$($operation.tag)'. Read the document to see the available tags." }
      foreach ($control in $controls) {
        if ($control.LockContents) { Fail 'office_content_control_locked' "Content control '$($operation.tag)' is locked." }
        Check-ControlText $control $operation
      }
      [void]$targets.Add($controls)
    } elseif (@('replace_text', 'insert_paragraph', 'delete_paragraph', 'apply_style', 'add_comment', 'add_footnote') -contains $operation.type) {
      $paragraph = Word-Target $Doc $operation
      if ($operation.type -eq 'apply_style' -or ($operation.type -eq 'insert_paragraph' -and $operation.style)) {
        if (!$operation.style) { Fail 'office_operation_invalid' 'apply_style needs a style name.' }
        try { $style = $Doc.Styles.Item([string]$operation.style) }
        catch { Fail 'office_style_missing' "Style '$($operation.style)' does not exist in this document." }
        if ($null -eq $style) { Fail 'office_style_missing' "Style '$($operation.style)' does not exist in this document." }
        # wdStyleTypeParagraph and wdStyleTypeLinked can both style a paragraph.
        if ($style.Type -notin @(1,6)) { Fail 'office_style_not_paragraph' "Style '$($operation.style)' is not a paragraph style." }
      }
      if ($operation.find) { [void](Word-FindRange $Doc $paragraph ([string]$operation.find)) }
      [void]$targets.Add($paragraph)
    } else { Fail 'office_operation_unknown' "Unknown Word operation '$($operation.type)'." }
  }
  $word = $Doc.Application
  $localIdentity = $word.Options.UseLocalUserInfo
  $previousTrack = $Doc.TrackRevisions
  $started = Get-Date
  $applied = New-List
  $i = $null
  $undo = $word.UndoRecord
  $undo.StartCustomRecord('EditorLM: ' + ((@($operations | ForEach-Object { $_.type }) | Select-Object -Unique) -join ', '))
  try {
    # Signed-in Word otherwise attributes agent revisions to the Office account,
    # which prevents Word-Revisions from selecting only EditorLM's changes.
    $word.Options.UseLocalUserInfo = $true
    $previousUser = $word.UserName
    $previousInitials = $word.UserInitials
    $word.UserName = $author
    $word.UserInitials = $initials
    $Doc.TrackRevisions = [bool]$track
    for ($i = 0; $i -lt $operations.Count; $i++) {
      $operation = $operations[$i]
      $target = $targets[$i]
      switch ($operation.type) {
        'replace_text' {
          $range = if ($operation.find) { Word-FindRange $Doc $target ([string]$operation.find) } else { Word-BodyRange $Doc $target }
          $range.Text = Office-Text $operation.text
        }
        'insert_paragraph' {
          if ($operation.position -eq 'before') {
            $at = $target.Range.Start
            $Doc.Range($at, $at).InsertBefore((Office-Text $operation.text) + [char]13)
            $created = $Doc.Range($at, $at).Paragraphs.Item(1)
          } else {
            $at = $target.Range.End - 1
            $Doc.Range($at, $at).InsertAfter([string][char]13 + (Office-Text $operation.text))
            $created = $Doc.Range($at + 1, $at + 1).Paragraphs.Item(1)
          }
          if ($operation.style) { $created.Style = [string]$operation.style }
        }
        'delete_paragraph' { $target.Range.Delete() | Out-Null }
        'apply_style' {
          if (-not $operation.style) { Fail 'office_operation_invalid' 'apply_style needs a style name.' }
          try { $target.Style = [string]$operation.style } catch { Fail 'office_style_missing' "Style '$($operation.style)' does not exist in this document. Use a style name returned by the read tool." }
        }
        'add_comment' {
          $range = if ($operation.find) { Word-FindRange $Doc $target ([string]$operation.find) } else { Word-BodyRange $Doc $target }
          [void]$Doc.Comments.Add($range, [string]$operation.comment)
        }
        'add_footnote' {
          $end = if ($operation.find) { (Word-FindRange $Doc $target ([string]$operation.find)).End } else { $target.Range.End - 1 }
          [void]$Doc.Footnotes.Add($Doc.Range($end, $end), [System.Reflection.Missing]::Value, [string]$operation.text)
        }
        'fill_content_control' {
          foreach ($control in $target) { Check-ControlText $control $operation }
          foreach ($control in $target) { $control.Range.Text = Office-Text $operation.text }
        }
      }
      [void]$applied.Add($operation.type)
    }
  } catch {
    if ($null -ne $i -and $i -lt $operations.Count) {
      $completed = if ($applied.Count) { $applied -join ', ' } else { 'none' }
      Fail 'office_edit_incomplete' "Completed operations ($($applied.Count)): $completed. Operation $($i + 1) ($($operations[$i].type)) failed and may have partially applied. Later operations were not attempted. Re-read the open document before retrying. $($_.Exception.Message)"
    }
    throw
  } finally {
    try {
      $Doc.TrackRevisions = $previousTrack
      if ($null -ne $previousUser) { $word.UserName = $previousUser }
      if ($null -ne $previousInitials) { $word.UserInitials = $previousInitials }
    } finally {
      try { $word.Options.UseLocalUserInfo = $localIdentity }
      finally { $undo.EndCustomRecord() }
    }
  }
  $result = [ordered]@{ applied = $applied; trackChanges = [bool]$track; saved = $false; route = 'live' }
  if ($track) {
    $others = 0
    foreach ($revision in $Doc.Revisions) {
      try { if ($revision.Date -ge $started.AddSeconds(-2) -and [string]$revision.Author -ne $author) { $others++ } } catch {}
    }
    if ($others -gt 0) { $result.authorNote = 'Word recorded these changes under the signed-in Office user. To show them as EditorLM, enable "Always use these values regardless of sign in to Office" in Word Options > General.' }
  }
  return $result
}

function Word-Revisions($Doc, $Request) {
  $action = [string]$Request.action
  if (@('accept', 'reject') -notcontains $action) { Fail 'office_operation_invalid' 'action must be accept or reject.' }
  $low = $null; $high = $null
  if ($Request.from_paragraph) {
    $last = if ($Request.to_paragraph) { [int]$Request.to_paragraph } else { [int]$Request.from_paragraph }
    $count = $Doc.Paragraphs.Count
    if ([int]$Request.from_paragraph -lt 1 -or $last -gt $count -or $last -lt [int]$Request.from_paragraph) { Fail 'office_paragraph_missing' 'That paragraph range does not exist.' }
    $low = $Doc.Paragraphs.Item([int]$Request.from_paragraph).Range.Start
    $high = $Doc.Paragraphs.Item($last).Range.End
  }
  $selected = New-List
  foreach ($revision in $Doc.Revisions) {
    if ([string]$revision.Author -ne $author) { continue }
    if ($null -ne $low -and ($revision.Range.End -lt $low -or $revision.Range.Start -gt $high)) { continue }
    [void]$selected.Add($revision)
  }
  $undo = $Doc.Application.UndoRecord
  $undo.StartCustomRecord("EditorLM: $action changes")
  try {
    for ($i = $selected.Count - 1; $i -ge 0; $i--) { if ($action -eq 'accept') { $selected[$i].Accept() } else { $selected[$i].Reject() } }
  } finally { $undo.EndCustomRecord() }
  return [ordered]@{ action = $action; revisions = $selected.Count; saved = $false; route = 'live' }
}

# ------------------------------------------------------------------ Excel
function Column-Name([int]$Number) {
  $name = ''
  while ($Number -gt 0) { $mod = ($Number - 1) % 26; $name = [char](65 + $mod) + $name; $Number = [int][Math]::Floor(($Number - $mod) / 26) }
  return $name
}

function Comparable($Value) {
  if ($null -eq $Value) { return '' }
  if ($Value -is [double] -or $Value -is [decimal] -or $Value -is [single] -or $Value -is [int] -or $Value -is [long]) {
    $number = [double]$Value
    if ([Math]::Floor($number) -eq $number -and [Math]::Abs($number) -lt 1e15) { return ([long]$number).ToString([Globalization.CultureInfo]::InvariantCulture) }
    return $number.ToString('R', [Globalization.CultureInfo]::InvariantCulture)
  }
  if ($Value -is [bool]) { if ($Value) { return 'True' } else { return 'False' } }
  return [string]$Value
}

function Excel-Wait($App) {
  while (-not $App.Ready) {
    if ((Get-Date) -gt $deadline) { Fail 'office_application_busy' 'Excel is busy (a cell is being edited or a dialog is open). Finish that action in Excel and retry.' }
    Start-Sleep -Milliseconds 250
  }
}

function Excel-Sheet($Book, $Name) {
  if (-not $Name) { return $Book.ActiveSheet }
  foreach ($sheet in $Book.Worksheets) { if ([string]$sheet.Name -eq [string]$Name) { return $sheet } }
  $names = @($Book.Worksheets | ForEach-Object { $_.Name }) -join ', '
  Fail 'office_sheet_missing' "Sheet '$Name' does not exist. Sheets: $names"
}

function Excel-Grid($Range) {
  $rows = [int]$Range.Rows.Count; $columns = [int]$Range.Columns.Count
  $values = $Range.Value2; $formulas = $Range.Formula
  $grid = New-Object 'object[,]' $rows, $columns
  for ($r = 1; $r -le $rows; $r++) {
    for ($c = 1; $c -le $columns; $c++) {
      if ($rows -eq 1 -and $columns -eq 1) { $value = $values; $formula = $formulas } else { $value = $values[$r, $c]; $formula = $formulas[$r, $c] }
      $grid[($r - 1), ($c - 1)] = @{ value = $value; formula = [string]$formula }
    }
  }
  return , $grid
}

function Excel-Entry($Cell) {
  if ($Cell.formula.StartsWith('=')) { return @{ f = $Cell.formula } }
  if ($null -eq $Cell.value) { return @{} }
  return @{ v = $Cell.value }
}

function Excel-Read($Book, $Request) {
  $sheet = Excel-Sheet $Book $Request.sheet
  if ($Request.range) {
    try { $range = $sheet.Range([string]$Request.range) } catch { Fail 'office_range_invalid' "Range '$($Request.range)' is not a valid A1 range." }
  } else { $range = $sheet.UsedRange }
  $rows = [int]$range.Rows.Count; $columns = [int]$range.Columns.Count
  $truncated = $rows * $columns -gt 2000
  if ($truncated) { $rows = [Math]::Max(1, [int][Math]::Floor(2000 / $columns)); $range = $range.Resize($rows, [Math]::Min($columns, 2000)) ; $columns = [int]$range.Columns.Count }
  $grid = Excel-Grid $range
  $output = New-List
  for ($r = 0; $r -lt $rows; $r++) {
    $line = New-List
    for ($c = 0; $c -lt $columns; $c++) {
      $entry = Excel-Entry $grid[$r, $c]
      $entry.a = (Column-Name ($range.Column + $c)) + ($range.Row + $r)
      [void]$line.Add($entry)
    }
    [void]$output.Add($line)
  }
  $names = New-List
  foreach ($name in $Book.Names) { [void]$names.Add([string]$name.Name) }
  return [ordered]@{ sheets = @($Book.Worksheets | ForEach-Object { [string]$_.Name }); sheet = [string]$sheet.Name; range = [string]$range.Address($false, $false); cells = $output; truncated = $truncated; names = $names; route = 'live' }
}

function Excel-Edit($Book, $Request) {
  $operations = @($Request.operations)
  if ($operations.Count -eq 0) { Fail 'office_operation_invalid' 'operations must list at least one change.' }
  $app = $Book.Application
  Excel-Wait $app
  $plans = New-List
  foreach ($operation in $operations) {
    switch ($operation.type) {
      'set_values' {
        $sheet = Excel-Sheet $Book $operation.sheet
        try { $range = $sheet.Range([string]$operation.range) } catch { Fail 'office_range_invalid' "Range '$($operation.range)' is not a valid A1 range." }
        $rows = [int]$range.Rows.Count; $columns = [int]$range.Columns.Count
        $values = @($operation.values); $expected = @($operation.expected)
        if ($values.Count -ne $rows -or @($values | Where-Object { @($_).Count -ne $columns }).Count -gt 0) { Fail 'office_values_shape' 'values must be a 2D list with the same shape as the range.' }
        if ($expected.Count -ne $rows -or @($expected | Where-Object { @($_).Count -ne $columns }).Count -gt 0) { Fail 'office_expected_text_required' 'expected must be a 2D list of the current values/formulas you read (null for empty cells).' }
        $grid = Excel-Grid $range
        for ($r = 0; $r -lt $rows; $r++) { for ($c = 0; $c -lt $columns; $c++) {
          $entry = Excel-Entry $grid[$r, $c]
          $current = if ($entry.ContainsKey('f')) { $entry.f } else { Comparable $entry.v }
          $wanted = @($expected[$r])[$c]
          if ($current -ne (Comparable $wanted)) { Fail 'office_text_changed' ("Cell " + (Column-Name ($range.Column + $c)) + ($range.Row + $r) + " changed since it was read; nothing was written. Read the range again.") }
        } }
        [void]$plans.Add(@{ operation = $operation; range = $range; grid = $grid; rows = $rows; columns = $columns })
      }
      'add_sheet' {
        $name = ([string]$operation.name).Trim()
        if (-not $name -or @($Book.Worksheets | Where-Object { $_.Name -eq $name }).Count -gt 0) { Fail 'office_sheet_invalid' 'Give a new, unused sheet name.' }
        [void]$plans.Add(@{ operation = $operation })
      }
      'add_note' {
        $sheet = Excel-Sheet $Book $operation.sheet
        try { $cell = $sheet.Range([string]$operation.cell) } catch { Fail 'office_range_invalid' "Cell '$($operation.cell)' is not valid." }
        [void]$plans.Add(@{ operation = $operation; cell = $cell })
      }
      default { Fail 'office_operation_unknown' "Unknown Excel operation '$($operation.type)'." }
    }
  }
  $applied = New-List
  foreach ($plan in $plans) {
    $operation = $plan.operation
    switch ($operation.type) {
      'set_values' {
        $mark = $operation.mark_changes -ne $false
        for ($r = 0; $r -lt $plan.rows; $r++) { for ($c = 0; $c -lt $plan.columns; $c++) {
          $cell = $plan.range.Cells.Item($r + 1, $c + 1)
          $value = @($operation.values[$r])[$c]
          $entry = Excel-Entry $plan.grid[$r, $c]
          $previous = if ($entry.ContainsKey('f')) { $entry.f } else { Comparable $entry.v }
          if ($null -eq $value) { [void]$cell.ClearContents() }
          elseif ($value -is [string] -and $value.StartsWith('=')) { $cell.Formula = $value }
          else { $cell.Value2 = $value }
          if ($mark -and $previous -ne (Comparable $value) -and $null -eq $cell.Comment) {
            $shown = if ($previous) { $previous } else { '(empty)' }
            [void]$cell.AddComment("EditorLM: previous value: $shown")
          }
        } }
      }
      'add_sheet' {
        $created = $Book.Worksheets.Add([System.Reflection.Missing]::Value, $Book.Worksheets.Item($Book.Worksheets.Count))
        $created.Name = ([string]$operation.name).Trim()
      }
      'add_note' {
        if ($null -eq $plan.cell.Comment) { [void]$plan.cell.AddComment([string]$operation.text) } else { [void]$plan.cell.Comment.Text([string]$operation.text) }
      }
    }
    [void]$applied.Add($operation.type)
  }
  return [ordered]@{ applied = $applied; saved = $false; route = 'live' }
}

# ------------------------------------------------------------- PowerPoint
$placeholderNames = @{ 1 = 'title'; 2 = 'body'; 3 = 'center_title'; 4 = 'subtitle'; 7 = 'object'; 8 = 'chart'; 12 = 'table'; 13 = 'slide_number'; 15 = 'date'; 16 = 'footer'; 18 = 'picture' }

function Shape-Text($Shape) {
  if ($Shape.HasTextFrame -ne -1) { return $null }
  return ([string]$Shape.TextFrame.TextRange.Text).Replace([string][char]13, "`n").Replace([string][char]11, "`n")
}

function Notes-Shape($Slide) {
  foreach ($shape in $Slide.NotesPage.Shapes.Placeholders) { if ($shape.PlaceholderFormat.Type -eq 2) { return $shape } }
  return $null
}

function Notes-Text($Slide) {
  $shape = Notes-Shape $Slide
  if ($null -eq $shape) { return '' }
  return Shape-Text $shape
}

function Pptx-Slide($Presentation, $Identifier) {
  try { return $Presentation.Slides.FindBySlideID([int]$Identifier) } catch { Fail 'office_slide_missing' "Slide $Identifier does not exist. Read the presentation again." }
}

function Pptx-Shape($Slide, $Identifier) {
  foreach ($shape in $Slide.Shapes) { if ([int]$shape.Id -eq [int]$Identifier) { return $shape } }
  Fail 'office_shape_missing' "Shape $Identifier does not exist on that slide."
}

function Pptx-PowerPointText($Value) { return ([string]$Value).Replace("`r`n", "`n").Replace("`n", [string][char]13) }

function ConvertTo-PptColor([string]$Color) {
  return [Convert]::ToInt32($Color.Substring(5,2) + $Color.Substring(3,2) + $Color.Substring(1,2),16)
}
function ConvertFrom-PptColor([int]$Color) {
  return ('#{0:X2}{1:X2}{2:X2}' -f ($Color -band 255),(($Color -shr 8) -band 255),(($Color -shr 16) -band 255))
}

function Get-PptShapeStyle($Shape) {
  $style=[ordered]@{}
  try {
    if ($Shape.Fill.Visible -eq 0) { $style.fill_color='none' }
    elseif ($Shape.Fill.Type -eq 1) { $style.fill_color=ConvertFrom-PptColor $Shape.Fill.ForeColor.RGB }
    if ($Shape.Line.Visible -eq 0) { $style.line_color='none' }
    else { $style.line_color=ConvertFrom-PptColor $Shape.Line.ForeColor.RGB; $style.line_width=[double]$Shape.Line.Weight }
  } catch { }
  if ($Shape.HasTextFrame -eq -1) {
    try {
      $frame=$Shape.TextFrame
      $font=$frame.TextRange.Font
      $format=$frame.TextRange.ParagraphFormat
      if ($font.Name) { $style.font_name=[string]$font.Name }
      if ($font.Size -gt 0) { $style.font_size=[double]$font.Size }
      if ($font.Color.Type -eq 1) { $style.font_color=ConvertFrom-PptColor $font.Color.RGB }
      foreach ($key in 'bold','italic','underline') { if ($font.$key -in -1,0) { $style[$key]=[bool]$font.$key } }
      if ($format.Alignment -in 1,2,3,4) { $style.align=@('','left','center','right','justify')[[int]$format.Alignment] }
      if ($format.TextDirection -in 1,2) { $style.direction=@('','ltr','rtl')[[int]$format.TextDirection] }
      if ($frame.VerticalAnchor -in 1,3,4) { $style.vertical_align=@('','top','','middle','bottom')[[int]$frame.VerticalAnchor] }
      if ($frame.WordWrap -in -1,0) { $style.wrap=[bool]$frame.WordWrap }
      foreach ($side in 'Left','Right','Top','Bottom') { $prop='Margin'+$side; $style['margin_'+$side.ToLowerInvariant()]=[double]$frame.$prop }
    } catch { }
  }
  return $style
}

function Set-PptFill($Fill,[string]$Color) {
  if ($Color -eq 'none') { $Fill.Visible = 0 }
  else { $Fill.Visible = -1; $Fill.Solid(); $Fill.ForeColor.RGB = ConvertTo-PptColor $Color }
}
function Set-PptLayout($Presentation,$Operation) {
  $slide=Pptx-Slide $Presentation $Operation.slide
  $style=$Operation.style
  if ($Operation.type -eq 'move_slide') { $slide.MoveTo([int]$Operation.index); return }
  if ($Operation.type -eq 'set_background') {
    $slide.FollowMasterBackground = 0
    Set-PptFill $slide.Background.Fill $style.fill_color
    return
  }
  if ($Operation.type -eq 'format_shape') {
    $shape=Pptx-Shape $slide $Operation.shape
    if ($null -ne $Operation.width -or $null -ne $Operation.height) {
      # Otherwise PowerPoint can shrink the box again when the font or wrap changes.
      if ($shape.HasTextFrame -eq -1 -and $shape.TextFrame.AutoSize -eq 1) {
        $shape.TextFrame.AutoSize=0
      }
      $locked=$shape.LockAspectRatio
      try {
        if ($locked -eq -1) { $shape.LockAspectRatio=0 }
        if ($null -ne $Operation.width) { $shape.Width=[single]$Operation.width }
        if ($null -ne $Operation.height) { $shape.Height=[single]$Operation.height }
      } finally { if ($locked -eq -1) { $shape.LockAspectRatio=-1 } }
    }
    if ($null -ne $Operation.left) { $shape.Left=[single]$Operation.left }
    if ($null -ne $Operation.top) { $shape.Top=[single]$Operation.top }
  } else {
    if ($Operation.type -eq 'add_text_box') {
      $shape=$slide.Shapes.AddTextbox(1,[single]$Operation.left,[single]$Operation.top,[single]$Operation.width,[single]$Operation.height)
      $shape.TextFrame.AutoSize=0
    } else {
      $preset = switch($Operation.shape_type){'rounded_rectangle'{5} 'oval'{9} default{1}}
      $shape=$slide.Shapes.AddShape($preset,[single]$Operation.left,[single]$Operation.top,[single]$Operation.width,[single]$Operation.height)
    }
    if ($null -ne $Operation.text) { $shape.TextFrame.TextRange.Text=Pptx-PowerPointText $Operation.text }
  }
  if ($null -ne $Operation.rotation) { $shape.Rotation=[single]$Operation.rotation }
  if ($Operation.layer) { $shape.ZOrder([int]@{front=0;back=1;forward=2;backward=3}[$Operation.layer]) }
  if ($style.fill_color) { Set-PptFill $shape.Fill $style.fill_color }
  if ($style.line_color -eq 'none') { $shape.Line.Visible=0 }
  elseif ($style.line_color) { $shape.Line.Visible=-1; $shape.Line.ForeColor.RGB=ConvertTo-PptColor $style.line_color }
  if ($null -ne $style.line_width) { $shape.Line.Weight=[single]$style.line_width }
  if ($null -eq $style -or $shape.HasTextFrame -ne -1) { return }
  $frame=$shape.TextFrame
  $font=$frame.TextRange.Font
  $format=$frame.TextRange.ParagraphFormat
  if ($style.font_name) { $font.Name=$style.font_name; $font.NameComplexScript=$style.font_name }
  if ($null -ne $style.font_size) { $font.Size=[single]$style.font_size }
  if ($style.font_color) { $font.Color.RGB=ConvertTo-PptColor $style.font_color }
  foreach ($key in 'bold','italic','underline') { if ($null -ne $style.$key) { $font.$key = -[int]$style.$key } }
  if ($style.direction) { $format.TextDirection=@{ltr=1;rtl=2}[$style.direction] }
  if ($style.align) { $format.Alignment=@{left=1;center=2;right=3;justify=4}[$style.align] }
  if ($style.vertical_align) { $frame.VerticalAnchor=@{top=1;middle=3;bottom=4}[$style.vertical_align] }
  if ($null -ne $style.wrap) { $frame.WordWrap= -[int]$style.wrap }
  if ($null -ne $style.padding) {
    foreach ($attr in 'MarginLeft','MarginRight','MarginTop','MarginBottom') { $frame.$attr=[single]$style.padding }
  }
  if ($null -ne $style.space_before) { $format.LineRuleBefore=0; $format.SpaceBefore=[single]$style.space_before }
  if ($null -ne $style.space_after) { $format.LineRuleAfter=0; $format.SpaceAfter=[single]$style.space_after }
  if ($null -ne $style.line_spacing) { $format.LineRuleWithin=-1; $format.SpaceWithin=[single]$style.line_spacing }
}

function Pptx-Read($Presentation) {
  $slides = New-List
  foreach ($slide in $Presentation.Slides) {
    $shapes = New-List
    foreach ($shape in $slide.Shapes) {
      $item = [ordered]@{ shape = [int]$shape.Id; name = [string]$shape.Name }
      foreach ($key in 'left','top','width','height','rotation') { $item[$key]=[double]$shape.$key }
      $item.layer = [int]$shape.ZOrderPosition
      $item.style = Get-PptShapeStyle $shape
      try { if ($shape.Type -eq 14) { $type = [int]$shape.PlaceholderFormat.Type; $item.placeholder = $(if ($placeholderNames.ContainsKey($type)) { $placeholderNames[$type] } else { "type_$type" }) } } catch {}
      $text = Shape-Text $shape
      if ($null -ne $text) { $item.text = $text }
      [void]$shapes.Add($item)
    }
    [void]$slides.Add([ordered]@{ slide = [int]$slide.SlideID; index = [int]$slide.SlideIndex; layout = [string]$slide.CustomLayout.Name; shapes = $shapes; notes = (Notes-Text $slide) })
  }
  $layouts = New-List
  foreach ($design in $Presentation.Designs) { foreach ($layout in $design.SlideMaster.CustomLayouts) { [void]$layouts.Add([string]$layout.Name) } }
  $size=[ordered]@{width=[double]$Presentation.PageSetup.SlideWidth; height=[double]$Presentation.PageSetup.SlideHeight}
  $data=[ordered]@{ slideCount = $slides.Count; slides = $slides; layouts = $layouts; route = 'live'; slideSize=$size }
  $bytes=[Text.Encoding]::UTF8.GetBytes(($data | ConvertTo-Json -Compress -Depth 12))
  $sha=[Security.Cryptography.SHA256]::Create()
  try { $data.version=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
  return $data
}

function Expect-Text($Actual, $Operation, [string]$What, [string]$Field = 'expected_text') {
  if ($null -eq $Operation.PSObject.Properties[$Field]) { Fail 'office_expected_text_required' "Each operation needs ${Field}: the $What text you read." }
  if ((Normalize-Text $Actual) -ne (Normalize-Text $Operation.$Field)) { Fail 'office_text_changed' "The $What changed since it was read; nothing was overwritten. Read it again." }
}

function Pptx-Edit($Presentation, $Request) {
  $operations = @($Request.operations)
  if ($operations.Count -eq 0) { Fail 'office_operation_invalid' 'operations must list at least one change.' }
  $layouts=@('format_shape','add_text_box','add_shape','set_background','move_slide')
  if ($null -ne $Request.expected_version -or @($operations | Where-Object { $_.type -in $layouts }).Count -gt 0) {
    if ((Pptx-Read $Presentation).version -cne $Request.expected_version) {
      Fail 'office_layout_changed' 'The open presentation changed. Read it again before editing the same file.'
    }
  }
  foreach ($operation in $operations) {
    switch ($operation.type) {
      { $_ -in $layouts } {
        $slide=Pptx-Slide $Presentation $operation.slide
        if ($operation.type -eq 'move_slide' -and $operation.index -gt $Presentation.Slides.Count) {
          Fail 'office_layout_invalid' 'The new position exceeds the number of slides.'
        }
        if ($operation.type -eq 'format_shape') {
          $shape=Pptx-Shape $slide $operation.shape
          if ($null -ne $operation.expected_text) { Expect-Text (Shape-Text $shape) $operation 'shape' }
          if ($shape.HasTextFrame -ne -1 -and $null -ne $operation.style -and @($operation.style.PSObject.Properties.Name | Where-Object { $_ -notin 'fill_color','line_color','line_width' }).Count) {
            Fail 'office_layout_invalid' 'Use text styling on a shape with a text frame.'
          }
        }
      }
      'set_text' { $shape = Pptx-Shape (Pptx-Slide $Presentation $operation.slide) $operation.shape; $text = Shape-Text $shape; if ($null -eq $text) { Fail 'office_shape_no_text' 'That shape cannot hold text.' }; Expect-Text $text $operation 'shape' }
      'set_notes' { $slide = Pptx-Slide $Presentation $operation.slide; Expect-Text (Notes-Text $slide) $operation 'notes' }
      'delete_slide' { $slide = Pptx-Slide $Presentation $operation.slide; $title = if ($slide.Shapes.HasTitle) { Shape-Text $slide.Shapes.Title } else { '' }; Expect-Text $title $operation 'slide title' 'expected_title' }
      'add_slide' { if ($null -ne $operation.after_slide) { [void](Pptx-Slide $Presentation $operation.after_slide) } }
      'add_comment' { [void](Pptx-Slide $Presentation $operation.slide) }
      default { Fail 'office_operation_unknown' "Unknown PowerPoint operation '$($operation.type)'." }
    }
  }
  $applied = New-List
  try { $Presentation.Application.StartNewUndoEntry() } catch { }
  foreach ($operation in $operations) {
    switch ($operation.type) {
      { $_ -in $layouts } { Set-PptLayout $Presentation $operation }
      'set_text' { (Pptx-Shape (Pptx-Slide $Presentation $operation.slide) $operation.shape).TextFrame.TextRange.Text = Pptx-PowerPointText $operation.text }
      'set_notes' {
        $shape = Notes-Shape (Pptx-Slide $Presentation $operation.slide)
        if ($null -eq $shape) { Fail 'office_notes_missing' 'This slide has no speaker-notes area.' }
        $shape.TextFrame.TextRange.Text = Pptx-PowerPointText $operation.text
      }
      'delete_slide' { (Pptx-Slide $Presentation $operation.slide).Delete() }
      'add_slide' {
        $layout = $null
        foreach ($design in $Presentation.Designs) { foreach ($candidate in $design.SlideMaster.CustomLayouts) { if ($null -eq $layout -and [string]$candidate.Name -eq [string]$operation.layout) { $layout = $candidate } } }
        if ($null -eq $layout) { Fail 'office_layout_missing' "Layout '$($operation.layout)' does not exist. Use a layout name from the read tool." }
        $index = if ($null -ne $operation.after_slide) { (Pptx-Slide $Presentation $operation.after_slide).SlideIndex + 1 } else { $Presentation.Slides.Count + 1 }
        $slide = $Presentation.Slides.AddSlide($index, $layout)
        $body = $operation.body
        foreach ($shape in $slide.Shapes.Placeholders) {
          $type = [int]$shape.PlaceholderFormat.Type
          if (@(1, 3) -contains $type -and $null -ne $operation.title) { $shape.TextFrame.TextRange.Text = Pptx-PowerPointText $operation.title }
          elseif (@(2, 4, 7) -contains $type -and $null -ne $body) { $shape.TextFrame.TextRange.Text = Pptx-PowerPointText $body; $body = $null }
        }
      }
      'add_comment' {
        $slide = Pptx-Slide $Presentation $operation.slide
        try { [void]$slide.Comments.Add2(10, 10, $author, $initials, [string]$operation.text, 'AD', $author) }
        catch { [void]$slide.Comments.Add(10, 10, $author, $initials, [string]$operation.text) }
      }
    }
    [void]$applied.Add($operation.type)
  }
  return [ordered]@{ applied = $applied; saved = $false; route = 'live' }
}

# ------------------------------------------------------------------ main
$response = $null
[EditorLMMessageFilter]::Register()
try {
  $kind = [string]$request.kind
  $document = Require-Document $kind ([string]$request.path)
  if ($null -eq $document) {
    $progId = @{ word = 'Word.Application'; excel = 'Excel.Application'; powerpoint = 'PowerPoint.Application' }[$kind]
    $response = [ordered]@{ ok = $true; result = [ordered]@{ open = $false; appRunning = ($null -ne (Get-Application $progId)) } }
  } else {
    $result = switch ([string]$request.operation) {
      'status' {
        $status = [ordered]@{ open = $true; route = 'live'; unsavedChanges = -not [bool]$document.Saved }
        if ($kind -eq 'word') { $status.trackChanges = [bool]$document.TrackRevisions }
        $status
      }
      'word_read' { Word-Read $document $request }
      'word_edit' { Word-Edit $document $request }
      'word_revisions' { Word-Revisions $document $request }
      'excel_read' { Excel-Read $document $request }
      'excel_edit' { Excel-Edit $document $request }
      'pptx_read' { Pptx-Read $document }
      'pptx_edit' { Pptx-Edit $document $request }
      default { Fail 'office_operation_unknown' "Unknown operation '$($request.operation)'." }
    }
    $response = [ordered]@{ ok = $true; result = $result }
  }
} catch {
  $message = $_.Exception.Message
  if ($message.StartsWith('EDITORLM_OFFICE|')) {
    $parts = $message.Split('|', 3)
    $response = [ordered]@{ ok = $false; error = [ordered]@{ code = $parts[1]; message = $parts[2] } }
  } else {
    $response = [ordered]@{ ok = $false; error = [ordered]@{ code = 'office_automation_failed'; message = "Office automation failed: $message" } }
  }
} finally {
  [EditorLMMessageFilter]::Revoke()
}
[IO.File]::WriteAllText($ResponsePath, ($response | ConvertTo-Json -Depth 12 -Compress), (New-Object System.Text.UTF8Encoding($false)))
