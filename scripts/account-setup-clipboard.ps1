# Private owner-operated transfer only. Secret bytes arrive on stdin, not argv.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
try {
  if ($bytes.Length -eq 0) {
    [System.Windows.Forms.Clipboard]::Clear()
  } else {
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetText([Text.Encoding]::UTF8.GetString($bytes))
    # Registered Windows clipboard formats opt out of history and cloud sync.
    $disabled = [byte[]](0, 0, 0, 0)
    $data.SetData('ExcludeClipboardContentFromMonitorProcessing', [System.IO.MemoryStream]::new($disabled))
    $data.SetData('CanIncludeInClipboardHistory', [System.IO.MemoryStream]::new($disabled))
    $data.SetData('CanUploadToCloudClipboard', [System.IO.MemoryStream]::new($disabled))
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
  }
} catch {
  [Console]::Error.WriteLine('Private clipboard transfer failed.')
  exit 1
} finally {
  [Array]::Clear($bytes, 0, $bytes.Length)
}
