$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:KOTOBA_SPEECH_INPUT)) | ConvertFrom-Json
$wav = $env:KOTOBA_SPEECH_WAV
$locales = if ($data.locale -like 'en-*') { @($data.locale, $(if ($data.locale -eq 'en-GB') { 'en-US' } else { 'en-GB' })) } else { @($data.locale) }

function Speak-OneCore {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $type = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $streamType = [Windows.Media.SpeechSynthesis.SpeechSynthesisStream,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $voices = @()
    foreach ($loc in $locales) {
        $voices = @($type::AllVoices | Where-Object { $_.Language -eq $loc })
        if ($voices.Count) { break }
    }
    if (!$voices.Count -and $data.locale -like 'en-*') {
        $voices = @($type::AllVoices | Where-Object { $_.Language -like 'en-*' })
    }
    if (!$voices.Count) { throw "Missing $($data.locale) voice" }
    $selected = $voices | Where-Object { $_.Id -eq $data.voice -or $_.DisplayName -eq $data.voice } | Select-Object -First 1
    if (!$selected) {
        # Older preferences store SAPI voice names. Honor an installed explicit selection.
        if ($data.voice -and (Find-SapiVoice $true)) { throw 'Selected SAPI 5 voice' }
        $selected = $voices[0]
    }
    $synth = $type::new()
    try {
        $synth.Voice = $selected
        $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
            $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
        } | Select-Object -First 1
        if ($synth.Options -and $synth.Options.PSObject.Properties['SpeakingRate']) {
            $synth.Options.SpeakingRate = [double]$data.rate
            $operation = $synth.SynthesizeTextToStreamAsync([string]$data.text)
        } else {
            # Earlier Windows 10 versions support speed through SSML.
            $rate = [int][Math]::Round(100 * [double]$data.rate)
            $text = [Security.SecurityElement]::Escape([string]$data.text)
            $ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="{0}"><prosody rate="{1}%">{2}</prosody></speak>' -f $selected.Language, $rate, $text
            $operation = $synth.SynthesizeSsmlToStreamAsync($ssml)
        }
        $task = $asTask.MakeGenericMethod($streamType).Invoke($null, @($operation))
        $stream = $task.GetAwaiter().GetResult()
        $inputStream = [IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
        try {
            $file = [IO.File]::Create($wav)
            try { $inputStream.CopyTo($file) } finally { $file.Dispose() }
        } finally { $inputStream.Dispose() }
        if ((Get-Item -LiteralPath $wav).Length -le 44) { throw 'Synthesized WAV audio is empty' }
        Add-Type -Namespace KotobaNative -Name WinAudio -MemberDefinition '[DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern bool PlaySoundW(string pszSound, IntPtr hmod, uint fdwSound);'
        # SND_FILENAME (0x20000) | SND_SYNC (0x0) | SND_NODEFAULT (0x2): return false instead of beeping on failure.
        [Console]::Error.WriteLine('KOTOBA_PLAYING')
        if (-not [KotobaNative.WinAudio]::PlaySoundW($wav, [IntPtr]::Zero, [uint32]0x00020002)) {
            throw 'Audio output device could not play synthesized WAV'
        }
    } finally {
        # Some Windows PowerShell versions project IClosable without a Dispose method.
        if ($synth.PSObject.Methods['Dispose']) { $synth.Dispose() }
    }
}

function Find-SapiVoice($exact) {
    try {
        Add-Type -AssemblyName System.Speech
        $probe = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            $voices = @()
            foreach ($loc in $locales) {
                $voices = @($probe.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq $loc })
                if ($voices.Count) { break }
            }
            if (!$voices.Count -and $data.locale -like 'en-*') {
                $voices = @($probe.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' })
            }
            $match = $voices | Where-Object { $_.VoiceInfo.Name -eq $data.voice } | Select-Object -First 1
            if ($match) { return $match.VoiceInfo.Name }
            if (!$exact -and $voices.Count) { return $voices[0].VoiceInfo.Name }
        } finally { $probe.Dispose() }
    } catch { if (!$exact) { throw } }
}

try {
    try { Speak-OneCore } catch {
        $oneCoreError = $_.Exception.Message
        try {
            $voice = Find-SapiVoice $false
            if (!$voice) { throw "Missing $($data.locale) voice" }
            $sapi = New-Object System.Speech.Synthesis.SpeechSynthesizer
            try {
                $sapi.SelectVoice($voice)
                $sapi.Rate = [Math]::Round([Math]::Log([double]$data.rate, 2) * 5)
                [Console]::Error.WriteLine('KOTOBA_PLAYING')
                $sapi.Speak([string]$data.text)
            } finally { $sapi.Dispose() }
        } catch { throw "OneCore: $oneCoreError / SAPI 5: $($_.Exception.Message)" }
    }
} finally {
    if ([IO.File]::Exists($wav)) { [IO.File]::Delete($wav) }
}
