"""`python -m dictbee_cli`：one-shot 转写；`python -m dictbee_cli serve` 起 HTTP 服务（§4.6）。"""

import sys


def main() -> None:
    argv = sys.argv[1:]
    if argv and argv[0] == "serve":
        from .server import main as serve_main

        sys.exit(serve_main(argv[1:]))
    from .dictbee_prep import main as prep_main

    sys.exit(prep_main(argv))


if __name__ == "__main__":
    main()
