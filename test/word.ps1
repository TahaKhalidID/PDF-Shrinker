# Uses the real Word on this PC. make: genuine test files.  check <files>: opens each one and saves it as a PDF for comparing.
param([string]$Do, [string[]]$Files)
$Files = $Files -split ','; $ErrorActionPreference = 'Stop'; $root = (Resolve-Path "$PSScriptRoot\samples\word").Path
$word = New-Object -ComObject Word.Application; $word.Visible = $false; $word.DisplayAlerts = 0; $word.AutomationSecurity = 3
try {
  if ($Do -eq 'make') {
    $doc = $word.Documents.Add(); $s = $word.Selection; 
    $s.Style = 'Heading 1'; $s.TypeText('Lab report'); $s.TypeParagraph(); $s.Style = 'Normal'; $s.TypeText('Made by the real Word. ' * 30); $s.TypeParagraph()
    foreach ($p in 'scan0.jpg','shot0.png','photo.jpg','shot1.png','scan1.jpg','opaque.png','seethrough.png','rotated.jpg','bitmap.bmp') { $null = $s.InlineShapes.AddPicture("$root\parts\$p", $false, $true); $s.TypeParagraph(); $s.TypeText("Caption for $p"); $s.TypeParagraph() }
    $t = $doc.Tables.Add($s.Range, 3, 3); $t.Cell(2,2).Range.Text = 'table cell'; $null = $s.EndKey([ref]6)
    $sh = $doc.Shapes.AddPicture("$root\parts\shot2.png", $false, $true, 60, 60, 300, 169); $sh.WrapFormat.Type = 0
    $null = $doc.Sections(1).Headers(1).Range.InlineShapes.AddPicture("$root\parts\shot3.png", $false, $true)
    foreach ($f in @(('report.docx',12),('report.docm',13),('report.dotx',14),('report.dotm',15),('old.doc',0))) { $doc.SaveAs2([ref]"$root\$($f[0])", [ref]$f[1], [ref]$false, [ref]'', [ref]$false) }
    $doc.SaveAs2([ref]"$root\locked.docx", [ref]12, [ref]$false, [ref]'secret', [ref]$false); $doc.Close([ref]0)
  } else {
    foreach ($f in $Files) {
      $full = (Resolve-Path $f).Path
      try { $d = $word.Documents.Open($full, $false, $true, $false, 'x'); $pdf = "$full.pdf"; $d.ExportAsFixedFormat($pdf, 17); "opened ok | pages $($d.ComputeStatistics(2)) | inline pictures $($d.InlineShapes.Count) | floating $($d.Shapes.Count) | characters $($d.Characters.Count) | $([IO.Path]::GetFileName($full))"; $d.Close([ref]0) }
      catch { "FAILED to open $([IO.Path]::GetFileName($full)): $($_.Exception.Message)" }
    }
  }
} catch { "SCRIPT ERROR: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)" } finally { $word.Quit([ref]0); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word) }
