"""PyInstaller 入口垫片：冻结态 sys.argv[1:] 原样交给 desktop.main()。"""
import sys
from dictbee_cli.desktop import main

if __name__ == "__main__":
    sys.exit(main())
