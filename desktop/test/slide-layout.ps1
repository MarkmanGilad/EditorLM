# Exercise the production Windows slide adapter with synthetic in-memory objects.
# Parse the file and import only its functions. No Office instance is contacted.
$ErrorActionPreference='Stop'
$source=Join-Path $PSScriptRoot '..\..\resources\project-shell\tools\office-live-com.ps1'
$tokens=$null
$errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $source).Path,[ref]$tokens,[ref]$errors)
if($errors.Count){throw $errors[0].Message}
foreach($entry in $tree.EndBlock.Statements){
  if($entry -is [System.Management.Automation.Language.FunctionDefinitionAst]) { . ([ScriptBlock]::Create($entry.Extent.Text)) }
}
$font=[pscustomobject]@{Name='Arial';NameComplexScript='Old';Size=12;Bold=0;Italic=0;Underline=0;Color=@{Type=1;RGB=0}}
$format=[pscustomobject]@{Alignment=1;TextDirection=1;LineRuleBefore=0;SpaceBefore=0;LineRuleAfter=0;SpaceAfter=0;LineRuleWithin=0;SpaceWithin=0}
$frame=[pscustomobject]@{TextRange=@{Font=$font;ParagraphFormat=$format;Text='Original'};VerticalAnchor=1;WordWrap=0;AutoSize=1;MarginLeft=0;MarginRight=0;MarginTop=0;MarginBottom=0}
$sample=[pscustomobject]@{Id=5;Name='Caption';HasTextFrame=-1;TextFrame=$frame;Type=17;Width=240;Height=50;Top=8;Left=80;Rotation=0;LockAspectRatio=-1;ZOrderPosition=1;Fill=@{Visible=0};Line=@{Visible=0};Order=$null}
$sample | Add-Member -MemberType ScriptMethod -Name ZOrder -Value {param($n) $this.Order=$n}
$slides=New-Object Collections.ArrayList
[void]$slides.Add([pscustomobject]@{SlideID=256;SlideIndex=1;CustomLayout=@{Name='Blank'};Shapes=@($sample);NotesPage=@{Shapes=@{Placeholders=@()}}})
$slides | Add-Member -MemberType ScriptMethod -Name FindBySlideID -Value {param($n) if($n -eq 256){return $this[0]};throw 'Unknown slide'}
$deck=[pscustomobject]@{Slides=$slides;Designs=@();PageSetup=@{SlideWidth=720;SlideHeight=540};Saved=$false}
Set-PptLayout $deck ([pscustomobject]@{type='format_shape';slide=256;shape=5;top=42})
if($frame.AutoSize -ne 1 -or $sample.Top -ne 42){throw 'Moving a box should keep its fit mode'}
$before=Pptx-Read $deck
$change=[pscustomobject]@{type='format_shape';slide=256;shape=5;expected_text='Original';left=32;width=400;layer='front';style=[pscustomobject]@{font_name='Aptos';font_color='#1234FE';bold=$true;italic=$false;align='right';direction='rtl';padding=6;vertical_align='middle';wrap=$true;line_spacing=1.2}}
$command=[pscustomobject]@{expected_version=$before.version;operations=@($change)}
$result=Pptx-Edit $deck $command
$after=Pptx-Read $deck
if($result.saved -ne $false -or $result.applied[0] -ne 'format_shape' -or $before.version -eq $after.version){throw 'Live edit state mismatch'}
if($sample.Left -ne 32 -or $sample.Width -ne 400 -or $sample.LockAspectRatio -ne -1 -or $sample.Order -ne 0){throw 'Layout mismatch'}
if($frame.AutoSize -ne 0){throw 'An explicitly sized box must not shrink to its text'}
if($font.NameComplexScript -ne 'Aptos' -or $font.Bold -ne -1 -or $format.TextDirection -ne 2 -or $format.Alignment -ne 3){throw 'RTL or font mismatch'}
if($after.slides[0].shapes[0].style.font_color -cne '#1234FE' -or $frame.MarginLeft -ne 6){throw 'Color or padding mismatch'}
try { $null=Pptx-Edit $deck $command; throw 'Stale edit unexpectedly accepted' }
catch {if($_.Exception.Message -notmatch 'office_layout_changed'){throw}}
Write-Output 'Passed simulated PowerPoint read, geometry, RTL, complex-script font, order, stale rejection and unsaved state.'
