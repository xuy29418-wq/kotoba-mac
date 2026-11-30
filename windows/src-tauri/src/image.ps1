Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$generic = $methods | Where-Object { $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$action = $methods | Where-Object { !$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await-Value($operation, [Type]$type) {
    $task = $generic.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.Wait()
    $task.Result
}
function Await-Action($operation) { $action.Invoke($null, @($operation)).Wait() }

$file = Await-Value ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KOTOBA_IMAGE)) ([Windows.Storage.StorageFile])
if (![string]::IsNullOrEmpty($env:KOTOBA_PDF_PAGE)) {
    $null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
    $pdf = Await-Value ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    $page = $pdf.GetPage([uint32]$env:KOTOBA_PDF_PAGE)
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]::new()
    $render = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]::new()
    $render.DestinationWidth = 1600
    Await-Action ($page.RenderToStreamAsync($stream, $render))
    $stream.Seek(0)
} else {
    $stream = Await-Value ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
}
$decoder = Await-Value ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$transform = [Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime]::new()
$ratio = [Math]::Min(1.0, 1800.0 / [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight))
$transform.ScaledWidth = [Math]::Max(1, [Math]::Round($decoder.PixelWidth * $ratio))
$transform.ScaledHeight = [Math]::Max(1, [Math]::Round($decoder.PixelHeight * $ratio))
$op = $decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)
$bitmap = Await-Value $op ([Windows.Graphics.Imaging.SoftwareBitmap])
if ($env:KOTOBA_IMAGE_MODE -eq 'vision') {
    $out = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]::new()
    $encoder = Await-Value ([Windows.Graphics.Imaging.BitmapEncoder]::CreateAsync([Windows.Graphics.Imaging.BitmapEncoder]::JpegEncoderId, $out)) ([Windows.Graphics.Imaging.BitmapEncoder])
    $encoder.SetSoftwareBitmap($bitmap)
    Await-Action ($encoder.FlushAsync())
    $out.Seek(0)
    $memory = New-Object IO.MemoryStream
    [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($out).CopyTo($memory)
    [Console]::Out.Write([Convert]::ToBase64String($memory.ToArray()))
} else {
    $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (!$engine) {
        $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
        if ($language) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language) }
    }
    if (!$engine) { throw 'Install a Windows OCR language pack' }
    $result = Await-Value ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $result.Lines | ForEach-Object { [Console]::Out.WriteLine($_.Text) }
}
