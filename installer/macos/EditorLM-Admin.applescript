on run arguments
    set commandText to ""
    repeat with argument in arguments
        set commandText to commandText & quoted form of (argument as text) & " "
    end repeat
    do shell script commandText with administrator privileges
end run
